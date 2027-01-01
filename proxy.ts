import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { ORBIT_SESSION_COOKIE, safeReturnTo, verifyOrbitSession } from "./lib/orbit-auth";

const PUBLIC_PATHS = new Set(["/login", "/api/auth/login", "/api/auth/logout", "/api/auth/session", "/manifest.webmanifest", "/sw.js", "/offline", "/offline/", "/offline-sw.js", "/offline-client.js", "/offline.css", "/offline-report.json", "/index.html"]);

function clearInvalidSession(response: NextResponse, hasSessionCookie: boolean) {
  if (!hasSessionCookie) return response;
  response.cookies.set(ORBIT_SESSION_COOKIE, "", {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: 0,
  });
  return response;
}

export function proxy(request: NextRequest) {
  const { pathname, search } = request.nextUrl;
  // Enter the exact anonymous shell whose runtime/lazy assets are saved together.
  // This keeps a first online local visit usable immediately after disconnection.
  if (pathname === "/offline" || pathname === "/offline/") return NextResponse.redirect(new URL("/index.html" + search, request.url));
  // Only this server-to-server POST uses ECDSA authentication instead of a browser session.
  // Its handler verifies the signature, signed audience and timestamp before any database access.
  if (pathname === "/api/dayline" && request.method === "POST" &&
      /^[A-Za-z0-9+/]{86}==$/.test(request.headers.get("x-dayline-signature") || "")) {
    return NextResponse.next();
  }
  const sessionCookie = request.cookies.get(ORBIT_SESSION_COOKIE)?.value;
  const user = verifyOrbitSession(sessionCookie);

  if (pathname === "/login" && user) {
    return NextResponse.redirect(new URL(safeReturnTo(request.nextUrl.searchParams.get("returnTo")), request.url));
  }
  if (PUBLIC_PATHS.has(pathname) || pathname.startsWith("/offline-packs/") || pathname.startsWith("/offline-assets/")) return NextResponse.next();
  if (user) return NextResponse.next();

  if (pathname.startsWith("/api/")) {
    return clearInvalidSession(NextResponse.json({ error: "Unauthorized" }, { status: 401 }), Boolean(sessionCookie));
  }
  const loginUrl = new URL("/login", request.url);
  loginUrl.searchParams.set("returnTo", `${pathname}${search}`);
  return clearInvalidSession(NextResponse.redirect(loginUrl), Boolean(sessionCookie));
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.svg|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico|woff2?)).*)"],
};
