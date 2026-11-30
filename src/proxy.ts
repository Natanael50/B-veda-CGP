import { NextRequest, NextResponse } from "next/server";
import { csrfFailureResponse, isTrustedApiMutation } from "@/lib/csrf";

export function proxy(req: NextRequest) {
  if (!isTrustedApiMutation(req)) return csrfFailureResponse();
  return NextResponse.next();
}

export const config = {
  matcher: ["/api/:path*"],
};
