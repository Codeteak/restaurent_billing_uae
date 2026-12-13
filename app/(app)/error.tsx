"use client";

import { useEffect } from "react";
import { Button } from "@/components/ui/button";

/** Any unexpected error inside the app screens: keep the shell, offer a retry. */
export default function AppError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    console.error(error);
  }, [error]);

  return (
    <div className="flex-1 flex items-center justify-center p-6">
      <div className="max-w-sm w-full rounded-xl border bg-white p-5 text-center space-y-3 shadow-sm">
        <h2 className="text-lg font-semibold">Something went wrong</h2>
        <p className="text-sm text-muted-foreground">
          Usually a dropped connection. Your open bill is kept on this device. Before
          creating it again, check Orders to see if it was already saved.
        </p>
        <div className="flex gap-2 justify-center">
          <Button className="h-11 bg-emerald-700 hover:bg-emerald-800" onClick={() => reset()}>
            Try again
          </Button>
          <Button variant="outline" className="h-11" onClick={() => window.location.assign("/orders")}>
            Open Orders
          </Button>
        </div>
      </div>
    </div>
  );
}
