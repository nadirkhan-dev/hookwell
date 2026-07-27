"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "./ui/Button";
import { ErrorNote } from "./ui/ErrorNote";
import { Input } from "./ui/Input";

export function SignupForm({
  inviteToken,
  invitedEmail,
}: {
  inviteToken?: string;
  invitedEmail?: string;
}) {
  const router = useRouter();
  const [name, setName] = useState("");
  const [email, setEmail] = useState(invitedEmail ?? "");
  const [password, setPassword] = useState("");
  const [organizationName, setOrganizationName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const ready = name.trim() && email.trim() && password.length > 0;

  async function submit() {
    setBusy(true);
    setError(null);
    try {
      const url = inviteToken
        ? `/api/auth/signup?invite=${encodeURIComponent(inviteToken)}`
        : "/api/auth/signup";

      const response = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          name: name.trim(),
          email: email.trim(),
          password,
          organizationName: organizationName.trim() || undefined,
        }),
      });

      if (!response.ok) {
        const data: { message?: string; error?: string } = await response.json().catch(() => ({}));
        setError(data.message ?? describe(data.error));
        return;
      }

      router.replace("/endpoints");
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
        label="Your name"
        name="name"
        autoComplete="name"
        value={name}
        onChange={(event) => setName(event.target.value)}
      />
      <Input
        label="Email"
        name="email"
        type="email"
        autoComplete="email"
        value={email}
        readOnly={Boolean(invitedEmail)}
        onChange={(event) => setEmail(event.target.value)}
        hint={invitedEmail ? "This invitation was sent to this address." : undefined}
      />
      <Input
        label="Password"
        name="password"
        type="password"
        autoComplete="new-password"
        value={password}
        onChange={(event) => setPassword(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter" && ready) void submit();
        }}
        hint="At least 10 characters. Length matters more than symbols."
      />

      {!inviteToken && (
        <Input
          label="Workspace name (optional)"
          name="organizationName"
          value={organizationName}
          onChange={(event) => setOrganizationName(event.target.value)}
          hint="Defaults to your own name."
        />
      )}

      <ErrorNote>{error}</ErrorNote>

      <Button variant="primary" loading={busy} disabled={!ready} onClick={submit}>
        {inviteToken ? "Join the team" : "Create account"}
      </Button>
    </div>
  );
}

function describe(code?: string): string {
  switch (code) {
    case "email_taken":
      return "That email already has an account. Try signing in instead.";
    case "signup_disabled":
      return "This instance is invitation-only. Ask an administrator for an invite.";
    case "invite_email_mismatch":
      return "This invitation was sent to a different email address.";
    case "weak_password":
      return "Choose a longer password.";
    default:
      return "Could not create the account.";
  }
}
