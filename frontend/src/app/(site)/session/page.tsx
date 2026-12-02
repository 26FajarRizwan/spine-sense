import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Live session",
  description:
    "Track your live posture score, session duration and slump alerts.",
};

// The workspace is rendered by LiveSessionHost in the site layout so that a
// running session survives navigation to other pages.
export default function SessionPage() {
  return null;
}
