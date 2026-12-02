"use client";

import { useEffect, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import { SessionWorkspace } from "@/components/SessionWorkspace";

type WorkspaceMode = "demo" | "authenticated";

const ROUTE_MODES: Record<string, WorkspaceMode> = {
  "/session": "authenticated",
  "/demo": "demo",
};

const MODE_PATHS: Record<WorkspaceMode, string> = {
  authenticated: "/session",
  demo: "/demo",
};

/**
 * Renders the live session workspace from the site layout instead of from the
 * session pages. With Cache Components, Next.js hides a page in React
 * <Activity> when the user navigates away, and hiding runs every effect
 * cleanup, which stopped the camera and pose model mid session. The layout
 * stays mounted across Home, Dashboard, Settings and the rest, so the
 * workspace is kept alive here (hidden with CSS) while a session is running.
 */
export function LiveSessionHost() {
  const pathname = usePathname();
  const router = useRouter();
  const routeMode = ROUTE_MODES[pathname] ?? null;
  const [mode, setMode] = useState(routeMode);
  const [keepAlive, setKeepAlive] = useState(false);

  // Follow the route, except while a session is running or waiting to be
  // saved: then the same workspace stays mounted wherever the user goes.
  const nextMode = keepAlive ? mode : routeMode;
  if (nextMode !== mode) setMode(nextMode);

  // While a session is alive it owns the session route. Opening the other one
  // (the Home page "Start Live Session" buttons point at /demo) leads back to
  // the running session instead of replacing it.
  const redirectTo =
    keepAlive && mode !== null && routeMode !== null && routeMode !== mode
      ? MODE_PATHS[mode]
      : null;

  useEffect(() => {
    if (redirectTo) router.replace(redirectTo);
  }, [redirectTo, router]);

  if (mode === null) return null;

  return (
    <SessionWorkspace
      key={mode}
      mode={mode}
      visible={routeMode === mode}
      onKeepAliveChange={setKeepAlive}
    />
  );
}
