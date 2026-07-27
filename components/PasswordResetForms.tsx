"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "./ui/Button";
import { ErrorNote } from "./ui/ErrorNote";
import { Input } from "./ui/Input";

export function ForgotPasswordForm() {
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);

  async function submit() {
    setBusy(true);
    try {
      await fetch("/api/auth/forgot-password", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email: email.trim() }),
      });
    } finally {
      setBusy(false);
      // Always the same outcome, whether or not the address is registered —
      // any difference here would reveal who has an account.
      setSent(true);
    }
  }

  if (sent) {
    return (
      <div className="flex flex-col gap-3">
        <p className="text-sm text-body">
          If that address has an account, a reset link is on its way. It works once and expires in
          an hour.
        </p>
        <p className="text-xs text-muted">
          Self-hosting without SMTP configured? The link is written to the server log instead.
        </p>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      <Input
        label="Email"
        name="email"
        type="email"
        autoComplete="email"
        autoFocus
        value={email}
        onChange={(event) => setEmail(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter" && email.trim()) void submit();
        }}
      />
      <Button variant="primary" loading={busy} disabled={!email.trim()} onClick={submit}>
        Send a reset link
      </Button>
    </div>
  );
}

export function ResetPasswordForm({ token }: { token: string }) {
  const router = useRouter();
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit() {
    setBusy(true);
    setError(null);
    try {
      const response = await fetch("/api/auth/reset-password", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ token, password }),
      });

      if (!response.ok) {
        const data: { message?: string } = await response.json().catch(() => ({}));
        setError(data.message ?? "That link is no longer valid. Request a new one.");
        return;
      }

      router.replace("/endpoints");
      router.refresh();
    } catch {
      setError("Could not reach Hookwell.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col gap-4">
      <Input
        label="New password"
        name="password"
        type="password"
        autoComplete="new-password"
        autoFocus
        value={password}
        onChange={(event) => setPassword(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter" && password) void submit();
        }}
        hint="At least 10 characters."
      />
      <ErrorNote>{error}</ErrorNote>
      <Button variant="primary" loading={busy} disabled={!password} onClick={submit}>
        Set the new password
      </Button>
    </div>
  );
}
