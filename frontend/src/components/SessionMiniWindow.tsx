"use client";

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";

/**
 * Always-on-top mini window for a live session, built on the Document
 * Picture-in-Picture API (Chrome / Edge 116+). It stays visible over other
 * tabs and other apps. Everything renders locally; nothing is sent anywhere.
 */

interface DocumentPictureInPictureApi {
  requestWindow(options?: { width?: number; height?: number }): Promise<Window>;
  readonly window: Window | null;
}

function getPipApi(): DocumentPictureInPictureApi | null {
  if (typeof window === "undefined") return null;
  return (
    (window as Window & { documentPictureInPicture?: DocumentPictureInPictureApi })
      .documentPictureInPicture ?? null
  );
}

const subscribeNever = () => () => undefined;
const readSupported = () => getPipApi() !== null;
const readUnsupported = () => false;

/** True in browsers that can open the floating mini window. */
export function useMiniWindowSupported(): boolean {
  return useSyncExternalStore(subscribeNever, readSupported, readUnsupported);
}

const MINI_WIDTH = 380;
const MINI_HEIGHT = 76;

function prepareWindow(pip: Window) {
  const doc = pip.document;
  doc.title = "SpineSense live";
  // Copy the app's fonts and styles; the pill itself uses inline styles, so it
  // still looks right if a stylesheet cannot be copied.
  for (const sheet of Array.from(document.styleSheets)) {
    try {
      const css = Array.from(sheet.cssRules)
        .map((rule) => rule.cssText)
        .join("\n");
      const style = doc.createElement("style");
      style.textContent = css;
      doc.head.appendChild(style);
    } catch {
      if (sheet.href) {
        const link = doc.createElement("link");
        link.rel = "stylesheet";
        link.href = sheet.href;
        doc.head.appendChild(link);
      }
    }
  }
  const keyframes = doc.createElement("style");
  keyframes.textContent =
    "@keyframes spinesense-ping{75%,100%{transform:scale(2.2);opacity:0}}" +
    "html,body{margin:0;height:100%;background:#fff;overflow:hidden}";
  doc.head.appendChild(keyframes);
  doc.documentElement.className = document.documentElement.className;
  doc.body.className = document.body.className;
}

export function useMiniWindow() {
  const [pipWindow, setPipWindow] = useState<Window | null>(null);
  const openingRef = useRef(false);

  const open = useCallback(async (): Promise<boolean> => {
    const api = getPipApi();
    if (!api) return false;
    if (api.window) return true;
    if (openingRef.current) return false;
    openingRef.current = true;
    try {
      const pip = await api.requestWindow({ width: MINI_WIDTH, height: MINI_HEIGHT });
      prepareWindow(pip);
      pip.addEventListener("pagehide", () => setPipWindow(null), { once: true });
      setPipWindow(pip);
      return true;
    } catch (error) {
      console.warn("SpineSense: mini window could not open", error);
      return false;
    } finally {
      openingRef.current = false;
    }
  }, []);

  const close = useCallback(() => {
    try {
      getPipApi()?.window?.close();
    } catch {
      // Already closed.
    }
    setPipWindow(null);
  }, []);

  // Close the mini window if the page goes away.
  useEffect(() => () => {
    try {
      getPipApi()?.window?.close();
    } catch {
      // Already closed.
    }
  }, []);

  return { pipWindow, open, close };
}

function formatClock(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds));
  const minutes = Math.floor(safe / 60);
  const remaining = safe % 60;
  return `${String(minutes).padStart(2, "0")}:${String(remaining).padStart(2, "0")}`;
}

interface SessionMiniWindowProps {
  pipWindow: Window;
  startedAt: number | null;
  label: string;
  color: string;
  score: number | null;
  alert: boolean;
  onReturn: () => void;
}

export function SessionMiniWindow({ pipWindow, ...props }: SessionMiniWindowProps) {
  return createPortal(<MiniPill pipWindow={pipWindow} {...props} />, pipWindow.document.body);
}

function MiniPill({
  pipWindow,
  startedAt,
  label,
  color,
  score,
  alert,
  onReturn,
}: SessionMiniWindowProps) {
  const [now, setNow] = useState(() => Date.now());

  // The mini window stays visible, so its own timer keeps ticking every
  // second even while the main tab is in the background.
  useEffect(() => {
    const id = pipWindow.setInterval(() => setNow(Date.now()), 500);
    return () => pipWindow.clearInterval(id);
  }, [pipWindow]);

  const elapsed = startedAt === null ? 0 : (now - startedAt) / 1000;

  return (
    <div
      style={{
        boxSizing: "border-box",
        height: "100%",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: "8px",
        background: alert ? "#FEF2F2" : "#FFFFFF",
        transition: "background 200ms",
      }}
    >
      <div
        style={{
          display: "inline-flex",
          alignItems: "center",
          gap: "12px",
          maxWidth: "100%",
          borderRadius: "9999px",
          border: `1px solid ${alert ? "#FCA5A5" : "#E2E8F0"}`,
          background: "#FFFFFF",
          padding: "8px 16px 8px 12px",
          fontSize: "14px",
          lineHeight: "20px",
          boxShadow: "0 4px 14px rgba(15, 23, 42, 0.08)",
          whiteSpace: "nowrap",
          fontFamily: "inherit",
        }}
      >
        <span
          aria-hidden="true"
          style={{ position: "relative", display: "flex", width: "10px", height: "10px", flexShrink: 0 }}
        >
          <span
            style={{
              position: "absolute",
              inset: 0,
              borderRadius: "9999px",
              background: color,
              opacity: 0.75,
              animation: "spinesense-ping 1s cubic-bezier(0, 0, 0.2, 1) infinite",
            }}
          />
          <span
            style={{
              position: "relative",
              width: "10px",
              height: "10px",
              borderRadius: "9999px",
              background: color,
            }}
          />
        </span>
        <span style={{ fontWeight: 600, color: alert ? "#B91C1C" : "#0F172A" }}>{label}</span>
        <time
          style={{
            fontFamily: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace",
            fontVariantNumeric: "tabular-nums",
            color: "#475569",
          }}
        >
          {formatClock(elapsed)}
        </time>
        {score !== null ? <span style={{ color: "#475569" }}>Score {score}</span> : null}
        <button
          type="button"
          onClick={onReturn}
          style={{
            border: 0,
            background: "transparent",
            padding: 0,
            font: "inherit",
            fontWeight: 600,
            color: "#2563EB",
            cursor: "pointer",
          }}
        >
          Return
        </button>
      </div>
    </div>
  );
}
