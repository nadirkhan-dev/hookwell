"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "./ui/Button";
import { ErrorNote } from "./ui/ErrorNote";
import { Input } from "./ui/Input";

export function OnboardingForm() {
  const router = useRouter();
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit() {
    setBusy(true);
    setError(null);
    try {
      const response = await fetch("/api/organizations", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: name.trim() }),
      });
      if (!response.ok) {
        setError("Could not create the workspace.");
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
        label="Workspace name"
        name="name"
        autoFocus
        value={name}
        onChange={(event) => setName(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter" && name.trim()) void submit();
        }}
        placeholder="Acme Engineering"
      />
      <ErrorNote>{error}</ErrorNote>
      <Button variant="primary" loading={busy} disabled={!name.trim()} onClick={submit}>
        Create workspace
      </Button>
    </div>
  );
}
