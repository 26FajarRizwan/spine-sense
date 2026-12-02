import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Demo session",
  description:
    "Try the camera feed, skeleton overlay, score gauge and audio alerts in guest demo mode.",
};

// The workspace is rendered by LiveSessionHost in the site layout so that a
// running session survives navigation to other pages.
export default function DemoPage() {
  return null;
}
