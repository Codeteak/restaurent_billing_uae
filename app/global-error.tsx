"use client";

/** Last-resort boundary (root layout failed) — must render its own <html>. */
export default function GlobalError({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <html lang="en">
      <body
        style={{
          fontFamily: "system-ui, sans-serif",
          display: "flex",
          minHeight: "100vh",
          alignItems: "center",
          justifyContent: "center",
          margin: 0,
          background: "#f8fafc",
        }}
      >
        <div style={{ textAlign: "center", padding: 24, maxWidth: 360 }}>
          <h2 style={{ margin: "0 0 8px" }}>Something went wrong</h2>
          <p style={{ color: "#64748b", fontSize: 14 }}>
            Check the connection, then try again. Your open bill is kept on this device.
          </p>
          <button
            onClick={() => reset()}
            style={{
              marginTop: 12,
              height: 44,
              padding: "0 20px",
              borderRadius: 8,
              border: 0,
              background: "#047857",
              color: "white",
              fontSize: 15,
            }}
          >
            Try again
          </button>
        </div>
      </body>
    </html>
  );
}
