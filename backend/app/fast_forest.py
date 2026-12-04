"""Fast NumPy inference for the calibrated Random Forest posture model.

Scikit Learn's RandomForestClassifier.predict_proba runs every tree as its own
joblib task. For a single row that per tree overhead dominates: the saved
model holds 3 calibrated forests of 240 trees each and took about 0.3 seconds
per prediction. This module copies the fitted trees into flat NumPy arrays,
walks all 720 trees at once and then applies the same sigmoid calibration as
CalibratedClassifierCV. build_fast_predictor checks the result against the
Scikit Learn model and returns None when the two disagree, so callers can
fall back to the original model.
"""

import logging

import numpy as np
import pandas as pd
from scipy.special import expit

logger = logging.getLogger(__name__)

CHECK_RANDOM_ROWS = 512
CHECK_THRESHOLD_ROWS = 128
CHECK_TOLERANCE = 1e-9


class FastCalibratedForest:
    """Predicts class probabilities for a fitted CalibratedClassifierCV whose
    estimators are Random Forests calibrated with the sigmoid method."""

    def __init__(self, model) -> None:
        self.classes_ = np.asarray(model.classes_)
        n_classes = len(self.classes_)

        lefts, rights, features, thresholds, values, roots = [], [], [], [], [], []
        forest_starts, slopes, intercepts, positions = [], [], [], []
        offset = 0
        max_depth = 0

        for calibrated in model.calibrated_classifiers_:
            if calibrated.method != "sigmoid":
                raise ValueError(f"unsupported calibration method {calibrated.method}")
            forest = calibrated.estimator
            if len(forest.classes_) != n_classes:
                raise ValueError("forest classes do not match the model classes")

            forest_starts.append(len(roots))
            for estimator in forest.estimators_:
                tree = estimator.tree_
                node_ids = np.arange(tree.node_count)
                is_leaf = tree.children_left < 0
                # Leaves point to themselves, so walking a fixed number of
                # steps leaves every row on its leaf.
                lefts.append(np.where(is_leaf, node_ids, tree.children_left) + offset)
                rights.append(np.where(is_leaf, node_ids, tree.children_right) + offset)
                features.append(np.where(is_leaf, 0, tree.feature))
                thresholds.append(np.where(is_leaf, np.inf, tree.threshold))
                # Same normalization as DecisionTreeClassifier.predict_proba.
                leaf_values = np.array(tree.value[:, 0, :n_classes], dtype=np.float64)
                totals = leaf_values.sum(axis=1, keepdims=True)
                totals[totals == 0.0] = 1.0
                values.append(leaf_values / totals)
                roots.append(offset)
                offset += tree.node_count
                max_depth = max(max_depth, int(tree.max_depth))

            slopes.append([calibrator.a_ for calibrator in calibrated.calibrators])
            intercepts.append([calibrator.b_ for calibrator in calibrated.calibrators])
            positions.append(np.searchsorted(self.classes_, forest.classes_))

        self._left = np.concatenate(lefts).astype(np.intp)
        self._right = np.concatenate(rights).astype(np.intp)
        self._feature = np.concatenate(features).astype(np.intp)
        self._threshold = np.concatenate(thresholds)
        self._values = np.concatenate(values)
        self._roots = np.asarray(roots, dtype=np.intp)
        self._forest_starts = np.asarray(forest_starts, dtype=np.intp)
        self._trees_per_forest = np.diff(np.append(self._forest_starts, len(roots)))
        self._slopes = np.asarray(slopes, dtype=np.float64)
        self._intercepts = np.asarray(intercepts, dtype=np.float64)
        self._positions = positions
        self._max_depth = max_depth

    def predict_proba(self, rows: np.ndarray) -> np.ndarray:
        # Scikit Learn trees compare float32 inputs against float64 thresholds.
        x = np.asarray(rows, dtype=np.float32).astype(np.float64)
        row_index = np.arange(x.shape[0])[:, np.newaxis]

        node = np.broadcast_to(self._roots, (x.shape[0], self._roots.size)).copy()
        for _ in range(self._max_depth):
            go_left = x[row_index, self._feature[node]] <= self._threshold[node]
            node = np.where(go_left, self._left[node], self._right[node])

        # Average the tree probabilities inside each forest.
        tree_values = self._values[node]
        forest_proba = np.add.reduceat(tree_values, self._forest_starts, axis=1)
        forest_proba /= self._trees_per_forest[np.newaxis, :, np.newaxis]

        # Sigmoid calibration per class, as in _SigmoidCalibration.predict.
        scores = expit(-(self._slopes * forest_proba + self._intercepts))
        n_classes = len(self.classes_)
        mean_proba = np.zeros((x.shape[0], n_classes))
        for forest, position in enumerate(self._positions):
            proba = np.zeros((x.shape[0], n_classes))
            proba[:, position] = scores[:, forest, :]
            denominator = proba.sum(axis=1, keepdims=True)
            uniform = np.full_like(proba, 1.0 / n_classes)
            proba = np.divide(proba, denominator, out=uniform, where=denominator != 0)
            proba[(proba > 1.0) & (proba <= 1.0 + 1e-5)] = 1.0
            mean_proba += proba
        return mean_proba / len(self._positions)


def _check_rows(fast: FastCalibratedForest, n_features: int) -> np.ndarray:
    """Rows that spread across every split, plus rows that sit exactly on a
    split threshold to test the <= comparison."""
    rng = np.random.default_rng(0)
    internal = fast._threshold != np.inf
    rows = []
    for column in range(n_features):
        column_thresholds = fast._threshold[internal & (fast._feature == column)]
        if column_thresholds.size == 0:
            rows.append(rng.normal(size=CHECK_RANDOM_ROWS))
            continue
        low, high = column_thresholds.min(), column_thresholds.max()
        margin = 0.1 * (high - low) + 1e-3
        rows.append(rng.uniform(low - margin, high + margin, CHECK_RANDOM_ROWS))
    random_rows = np.column_stack(rows)

    edge_rows = random_rows[:CHECK_THRESHOLD_ROWS].copy()
    split_nodes = np.flatnonzero(internal)
    picks = rng.choice(split_nodes, size=CHECK_THRESHOLD_ROWS)
    edge_rows[np.arange(CHECK_THRESHOLD_ROWS), fast._feature[picks]] = fast._threshold[picks]
    return np.vstack([random_rows, edge_rows])


def build_fast_predictor(model, feature_names: list[str]) -> FastCalibratedForest | None:
    """Returns a FastCalibratedForest that matches model.predict_proba, or None
    when the model has an unsupported structure or the outputs disagree."""
    try:
        names = getattr(model, "feature_names_in_", None)
        if names is not None and list(names) != list(feature_names):
            raise ValueError("model feature order differs from the engine")
        fast = FastCalibratedForest(model)
        rows = _check_rows(fast, len(feature_names))
        expected = model.predict_proba(pd.DataFrame(rows, columns=feature_names))
        actual = fast.predict_proba(rows)
        if not np.allclose(actual, expected, rtol=0.0, atol=CHECK_TOLERANCE):
            raise ValueError("fast probabilities differ from the model")
        if not np.array_equal(actual.argmax(axis=1), expected.argmax(axis=1)):
            raise ValueError("fast predictions differ from the model")
    except Exception as error:  # noqa: BLE001 - any failure means use the model
        logger.warning("Fast posture inference disabled: %s", error)
        return None
    return fast
