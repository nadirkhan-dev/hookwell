"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "./ui/Button";
import { ErrorNote } from "./ui/ErrorNote";
import { Input } from "./ui/Input";

export function LoginForm({ next }: { next: string }) {
  const router = useRouter();
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit() {
    setBusy(true);
    setError(null);
    try {
      const response = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ token }),
      });

      if (response.status === 429) {
        setError("Too many attempts. Wait a minute and try again.");
        return;
      }
      if (!response.ok) {
        setError("That token does not match. Check ADMIN_TOKEN in your environment.");
        return;
      }

      router.replace(next);
      router.refresh();
    } catch {
      setError("Could not reach Hookwell. Is the server running?");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col gap-4">
      <Input
        label="Admin token"
        name="token"
        type="password"
        mono
        autoComplete="current-password"
        autoFocus
        value={token}
        onChange={(event) => setToken(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter" && token) void submit();
        }}
        hint="The value of ADMIN_TOKEN on the server."
      />
      <ErrorNote>{error}</ErrorNote>
      <Button variant="primary" loading={busy} disabled={!token} onClick={submit}>
        Sign in
      </Button>
    </div>
  );
}
