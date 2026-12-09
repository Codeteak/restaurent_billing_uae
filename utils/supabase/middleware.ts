import { createServerClient } from "@supabase/ssr";
import { type NextRequest, NextResponse } from "next/server";

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
const supabaseKey = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;

/**
 * Refresh Supabase auth cookies on each request.
 * POS uses jose access/refresh cookies for RBAC — this only keeps Supabase SSR in sync.
 */
export async function updateSession(request: NextRequest) {
  let supabaseResponse = NextResponse.next({
    request: {
      headers: request.headers,
    },
  });

  // POS auth is jose cookies; only touch Supabase Auth when a Supabase session cookie exists
  const hasSupabaseSession = request.cookies.getAll().some((c) => c.name.startsWith("sb-"));
  if (!supabaseUrl || !supabaseKey || !hasSupabaseSession) {
    return supabaseResponse;
  }

  const supabase = createServerClient(supabaseUrl, supabaseKey, {
    cookies: {
      getAll() {
        return request.cookies.getAll();
      },
      setAll(cookiesToSet) {
        cookiesToSet.forEach(({ name, value }) => request.cookies.set(name, value));
        supabaseResponse = NextResponse.next({
          request,
        });
        cookiesToSet.forEach(({ name, value, options }) =>
          supabaseResponse.cookies.set(name, value, options)
        );
      },
    },
  });

  // Required to refresh the auth token / cookies
  await supabase.auth.getUser();

  return supabaseResponse;
}
