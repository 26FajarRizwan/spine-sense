"use client";

import Link from "next/link";
import { useEffect, useState, type ReactNode } from "react";
import { getSupabaseBrowserClient } from "@/lib/supabaseClient";

// Reads only the locally stored session, so a button does not trigger the
// profile requests that useAuth makes.
function useSignedIn(): boolean {
  const [signedIn, setSignedIn] = useState(false);

  useEffect(() => {
    const supabase = getSupabaseBrowserClient();
    if (!supabase) return;
    let cancelled = false;

    void supabase.auth.getSession().then(({ data }) => {
      if (!cancelled) setSignedIn(Boolean(data.session));
    });
    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((_event, session) => {
      if (!cancelled) setSignedIn(Boolean(session));
    });

    return () => {
      cancelled = true;
      subscription.unsubscribe();
    };
  }, []);

  return signedIn;
}

/**
 * "Start Live Session" link: signed in users go to the live session, which is
 * saved to their dashboard, and guests go to the demo.
 */
export function StartSessionLink({
  className,
  children,
}: {
  className?: string;
  children: ReactNode;
}) {
  const signedIn = useSignedIn();
  return (
    <Link href={signedIn ? "/session" : "/demo"} className={className}>
      {children}
    </Link>
  );
}
