"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { Button } from "./ui/Button";
import { CopyButton } from "./ui/CopyButton";
import { EmptyState } from "./ui/EmptyState";
import { ErrorNote } from "./ui/ErrorNote";
import { Input } from "./ui/Input";
import { formatRelative } from "@/lib/format";
import { API_SCOPES, SCOPE_DESCRIPTIONS, type ApiScope } from "@/lib/scopes";
import { ROLES, type Role } from "@/lib/rbac";
import type { ApiKey } from "@/lib/apikeys";
import type { AlertRule } from "@/lib/alerts";
import type { Invitation, MemberView, ProjectWithStats } from "@/lib/tenancy";

/* ── Shared helpers ────────────────────────────────────────────────────── */

async function readError(response: Response, fallback: string): Promise<string> {
  const data: { message?: string; error?: string } = await response.json().catch(() => ({}));
  return data.message ?? data.error ?? fallback;
}

function Section({
  title,
  description,
  children,
  actions,
}: {
  title: string;
  description?: string;
  children: React.ReactNode;
  actions?: React.ReactNode;
}) {
  return (
    <section className="flex flex-col gap-3">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-lg font-medium text-strong">{title}</h2>
          {description && <p className="mt-0.5 text-sm text-muted">{description}</p>}
        </div>
        {actions}
      </div>
      {children}
    </section>
  );
}

/* ── Projects ──────────────────────────────────────────────────────────── */

export function ProjectsView({
  projects,
  orgId,
  canWrite,
}: {
  projects: ProjectWithStats[];
  orgId: string;
  canWrite: boolean;
}) {
  const router = useRouter();
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function create() {
    setBusy(true);
    setError(null);
    try {
      const response = await fetch(`/api/projects?orgId=${orgId}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: name.trim() }),
      });
      if (!response.ok) {
        setError(await readError(response, "Could not create the project."));
        return;
      }
      setName("");
      router.refresh();
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-6 px-4 py-8">
      <Section
        title="Projects"
        description="Each project keeps its own endpoints, captured requests, keys, and alerts."
      >
        {canWrite && (
          <div className="flex flex-col gap-2 sm:flex-row">
            <input
              value={name}
              onChange={(event) => setName(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && name.trim()) void create();
              }}
              placeholder="Payments integration"
              aria-label="New project name"
              className="h-10 flex-1 rounded-md border border-line surface-panel px-3 text-sm text-strong placeholder:text-muted/70 focus:border-[var(--color-signal-500)]"
            />
            <Button variant="primary" loading={busy} disabled={!name.trim()} onClick={create}>
              Create project
            </Button>
          </div>
        )}
        <ErrorNote>{error}</ErrorNote>

        {projects.length === 0 ? (
          <EmptyState
            title="No projects yet"
            description="Create one above to start capturing webhooks."
          />
        ) : (
          <ul className="flex flex-col gap-2">
            {projects.map((project) => (
              <li key={project.id}>
                <Link
                  href={`/endpoints?projectId=${project.id}`}
                  className="flex items-center gap-4 rounded-lg border border-line surface-panel px-4 py-3 transition-colors hover:border-[var(--color-signal-500)]"
                >
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-medium text-strong">
                      {project.name}
                    </span>
                    <span className="block truncate font-mono text-[11px] text-muted">
                      {project.endpointCount} endpoint{project.endpointCount === 1 ? "" : "s"} ·{" "}
                      {project.requestCount} captured
                    </span>
                  </span>
                  <span className="shrink-0 font-mono text-[11px] text-muted">
                    {formatRelative(project.lastReceivedAt)}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </Section>
    </div>
  );
}

/* ── Team ──────────────────────────────────────────────────────────────── */

const ROLE_SUMMARY: Record<Role, string> = {
  owner: "Everything, including deleting the workspace",
  admin: "Manage projects and people, but not delete the workspace",
  developer: "Create endpoints, replay requests, manage keys and alerts",
  viewer: "Read-only access to everything",
};

export function TeamView({
  orgId,
  members,
  invitations,
  currentUserId,
  canManage,
  isOwner,
}: {
  orgId: string;
  members: MemberView[];
  invitations: Invitation[];
  currentUserId: string;
  canManage: boolean;
  isOwner: boolean;
}) {
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<Role>("developer");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [inviteLink, setInviteLink] = useState<string | null>(null);

  const assignable = ROLES.filter((candidate) => isOwner || candidate !== "owner");

  async function invite() {
    setBusy(true);
    setError(null);
    setInviteLink(null);
    try {
      const response = await fetch(`/api/organizations/${orgId}/invitations`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email: email.trim(), role }),
      });
      if (!response.ok) {
        setError(await readError(response, "Could not send that invitation."));
        return;
      }
      const data: { link: string } = await response.json();
      setInviteLink(data.link);
      setEmail("");
      router.refresh();
    } finally {
      setBusy(false);
    }
  }

  async function changeRole(userId: string, next: Role) {
    const response = await fetch(`/api/organizations/${orgId}/members/${userId}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ role: next }),
    });
    if (!response.ok) setError(await readError(response, "Could not change that role."));
    router.refresh();
  }

  async function remove(userId: string, name: string) {
    if (!confirm(`Remove ${name} from this workspace?`)) return;
    const response = await fetch(`/api/organizations/${orgId}/members/${userId}`, {
      method: "DELETE",
    });
    if (!response.ok) setError(await readError(response, "Could not remove that person."));
    router.refresh();
  }

  const pending = invitations.filter((item) => !item.acceptedAt && !item.revokedAt);

  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-8 px-4 py-8">
      {canManage && (
        <Section title="Invite someone" description="They will get a link to join this workspace.">
          <div className="flex flex-col gap-2 sm:flex-row">
            <input
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              type="email"
              placeholder="colleague@example.com"
              aria-label="Email address"
              className="h-10 flex-1 rounded-md border border-line surface-panel px-3 text-sm text-strong placeholder:text-muted/70 focus:border-[var(--color-signal-500)]"
            />
            <select
              value={role}
              onChange={(event) => setRole(event.target.value as Role)}
              aria-label="Role"
              className="h-10 rounded-md border border-line surface-panel px-2 text-sm text-strong focus:border-[var(--color-signal-500)]"
            >
              {assignable.map((candidate) => (
                <option key={candidate} value={candidate}>
                  {candidate}
                </option>
              ))}
            </select>
            <Button variant="primary" loading={busy} disabled={!email.trim()} onClick={invite}>
              Send invite
            </Button>
          </div>
          <p className="text-xs text-muted">{ROLE_SUMMARY[role]}</p>

          {inviteLink && (
            <div className="flex items-center gap-2 rounded-md border border-line surface-sunken p-2">
              <code className="min-w-0 flex-1 truncate font-mono text-[11px] text-strong">
                {inviteLink}
              </code>
              <CopyButton value={inviteLink} label="Copy link" />
            </div>
          )}
          <ErrorNote>{error}</ErrorNote>
        </Section>
      )}

      <Section title="Members" description={`${members.length} in this workspace.`}>
        <ul className="overflow-hidden rounded-lg border border-line surface-panel">
          {members.map((member) => (
            <li
              key={member.userId}
              className="flex flex-wrap items-center gap-3 border-b border-line-soft px-4 py-3 last:border-b-0"
            >
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm text-strong">
                  {member.name}
                  {member.userId === currentUserId && (
                    <span className="ml-1.5 font-mono text-[10px] text-muted">you</span>
                  )}
                </span>
                <span className="block truncate font-mono text-[11px] text-muted">
                  {member.email} · last seen {formatRelative(member.lastLoginAt)}
                </span>
              </span>

              {canManage && member.userId !== currentUserId ? (
                <>
                  <select
                    value={member.role}
                    onChange={(event) => changeRole(member.userId, event.target.value as Role)}
                    aria-label={`Role for ${member.name}`}
                    className="h-8 rounded-md border border-line surface-raised px-2 font-mono text-[11px] text-strong"
                  >
                    {assignable.map((candidate) => (
                      <option key={candidate} value={candidate}>
                        {candidate}
                      </option>
                    ))}
                  </select>
                  <Button
                    size="sm"
                    variant="danger"
                    onClick={() => remove(member.userId, member.name)}
                  >
                    Remove
                  </Button>
                </>
              ) : (
                <span className="font-mono text-[11px] text-muted">{member.role}</span>
              )}
            </li>
          ))}
        </ul>
      </Section>

      {pending.length > 0 && (
        <Section title="Pending invitations">
          <ul className="overflow-hidden rounded-lg border border-line surface-panel">
            {pending.map((invitation) => (
              <li
                key={invitation.id}
                className="flex items-center gap-3 border-b border-line-soft px-4 py-2.5 last:border-b-0"
              >
                <span className="min-w-0 flex-1 truncate font-mono text-xs text-strong">
                  {invitation.email}
                </span>
                <span className="font-mono text-[11px] text-muted">{invitation.role}</span>
                {canManage && (
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={async () => {
                      await fetch(`/api/organizations/${orgId}/invitations/${invitation.id}`, {
                        method: "DELETE",
                      });
                      router.refresh();
                    }}
                  >
                    Revoke
                  </Button>
                )}
              </li>
            ))}
          </ul>
        </Section>
      )}
    </div>
  );
}

/* ── API keys ──────────────────────────────────────────────────────────── */

export function ApiKeysView({
  orgId,
  projectId,
  keys,
  canWrite,
}: {
  orgId: string;
  projectId: string;
  keys: ApiKey[];
  canWrite: boolean;
}) {
  const router = useRouter();
  const [name, setName] = useState("");
  const [scopes, setScopes] = useState<ApiScope[]>(["endpoints:read", "requests:read"]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [issued, setIssued] = useState<{ plaintext: string; note: string } | null>(null);

  async function create() {
    setBusy(true);
    setError(null);
    setIssued(null);
    try {
      const response = await fetch(`/api/keys?orgId=${orgId}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: name.trim(), scopes, projectId }),
      });
      if (!response.ok) {
        setError(await readError(response, "Could not create that key."));
        return;
      }
      const data: { plaintext: string; dropped: string[] } = await response.json();
      setIssued({
        plaintext: data.plaintext,
        note:
          data.dropped.length > 0
            ? `Some scopes were dropped because your role cannot grant them: ${data.dropped.join(", ")}.`
            : "",
      });
      setName("");
      router.refresh();
    } finally {
      setBusy(false);
    }
  }

  async function act(keyId: string, action: "revoke" | "rotate") {
    if (action === "revoke" && !confirm("Revoke this key? Anything using it stops working now."))
      return;

    const response =
      action === "revoke"
        ? await fetch(`/api/keys/${keyId}`, { method: "DELETE" })
        : await fetch(`/api/keys/${keyId}/rotate`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({}),
          });

    if (!response.ok) {
      setError(await readError(response, "That did not work."));
      return;
    }

    if (action === "rotate") {
      const data: { plaintext: string; message: string } = await response.json();
      setIssued({ plaintext: data.plaintext, note: data.message });
    }
    router.refresh();
  }

  const live = keys.filter((key) => !key.revokedAt);

  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-8 px-4 py-8">
      {canWrite && (
        <Section
          title="Create an API key"
          description="For scripts and services that manage endpoints without a browser."
        >
          <div className="flex flex-col gap-3 rounded-lg border border-line surface-panel p-4">
            <Input
              label="What is it for?"
              name="keyName"
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder="CI pipeline"
            />

            <fieldset className="flex flex-col gap-2">
              <legend className="text-xs font-medium tracking-wide text-muted uppercase">
                Scopes
              </legend>
              <div className="flex flex-wrap gap-2">
                {API_SCOPES.map((scope) => (
                  <label
                    key={scope}
                    title={SCOPE_DESCRIPTIONS[scope]}
                    className="flex cursor-pointer items-center gap-1.5 rounded border border-line px-2 py-1 font-mono text-[11px] text-body has-[:checked]:border-[var(--color-signal-500)] has-[:checked]:text-strong"
                  >
                    <input
                      type="checkbox"
                      checked={scopes.includes(scope)}
                      onChange={(event) =>
                        setScopes((current) =>
                          event.target.checked
                            ? [...current, scope]
                            : current.filter((item) => item !== scope),
                        )
                      }
                    />
                    {scope}
                  </label>
                ))}
              </div>
              <p className="text-[11px] text-muted">
                Scopes you cannot grant yourself are dropped automatically.
              </p>
            </fieldset>

            <div>
              <Button
                variant="primary"
                loading={busy}
                disabled={!name.trim() || scopes.length === 0}
                onClick={create}
              >
                Create key
              </Button>
            </div>
          </div>

          {issued && (
            <div className="flex flex-col gap-2 rounded-md border border-[var(--color-signal-500)] surface-sunken p-3">
              <p className="text-sm text-strong">Copy this now — it is never shown again.</p>
              <div className="flex items-center gap-2">
                <code className="min-w-0 flex-1 truncate font-mono text-xs text-strong">
                  {issued.plaintext}
                </code>
                <CopyButton value={issued.plaintext} label="Copy key" />
              </div>
              {issued.note && <p className="text-[11px] text-muted">{issued.note}</p>}
            </div>
          )}
          <ErrorNote>{error}</ErrorNote>
        </Section>
      )}

      <Section title="Keys" description={`${live.length} active.`}>
        {keys.length === 0 ? (
          <EmptyState
            title="No API keys"
            description="Create one above to manage endpoints from a script or CI job."
          />
        ) : (
          <ul className="overflow-hidden rounded-lg border border-line surface-panel">
            {keys.map((key) => {
              const expired =
                key.expiresAt !== null && new Date(key.expiresAt).getTime() <= Date.now();

              return (
                <li
                  key={key.id}
                  className="flex flex-wrap items-center gap-3 border-b border-line-soft px-4 py-3 last:border-b-0"
                >
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm text-strong">
                      {key.name}
                      {key.revokedAt && (
                        <span className="ml-2 font-mono text-[10px] text-[var(--color-rose-signal)]">
                          revoked
                        </span>
                      )}
                      {!key.revokedAt && expired && (
                        <span className="ml-2 font-mono text-[10px] text-muted">expired</span>
                      )}
                      {key.rotatedFrom && (
                        <span className="ml-2 font-mono text-[10px] text-muted">rotated</span>
                      )}
                    </span>
                    <span className="block truncate font-mono text-[11px] text-muted">
                      hw_live_{key.prefix}… · {key.scopes.join(", ")}
                    </span>
                    <span className="block font-mono text-[10px] text-muted">
                      created {formatRelative(key.createdAt)} · last used{" "}
                      {formatRelative(key.lastUsedAt)}
                    </span>
                  </span>

                  {canWrite && !key.revokedAt && !expired && (
                    <span className="flex gap-2">
                      <Button size="sm" onClick={() => act(key.id, "rotate")}>
                        Rotate
                      </Button>
                      <Button size="sm" variant="danger" onClick={() => act(key.id, "revoke")}>
                        Revoke
                      </Button>
                    </span>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </Section>
    </div>
  );
}

/* ── Alerts ────────────────────────────────────────────────────────────── */

const ALERT_LABEL: Record<string, string> = {
  delivery_failure: "A forward attempt fails",
  error_rate: "Failure rate crosses a threshold",
  endpoint_down: "An endpoint goes quiet",
  security: "Unusual security activity",
};

export function AlertsView({
  projectId,
  rules,
  channels,
  events,
  canWrite,
}: {
  projectId: string;
  rules: AlertRule[];
  channels: Array<{ id: string; name: string; type: string; target: string | null }>;
  events: Array<{ id: string; title: string; severity: string; createdAt: string }>;
  canWrite: boolean;
}) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [channelType, setChannelType] = useState<"slack" | "email">("slack");
  const [channelName, setChannelName] = useState("");
  const [channelTarget, setChannelTarget] = useState("");
  const [busy, setBusy] = useState(false);

  async function addChannel() {
    setBusy(true);
    setError(null);
    try {
      const response = await fetch("/api/channels", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          type: channelType,
          name: channelName.trim(),
          projectId,
          scope: "project",
          ...(channelType === "slack"
            ? { webhookUrl: channelTarget.trim() }
            : { to: channelTarget.trim() }),
        }),
      });
      if (!response.ok) {
        setError(await readError(response, "Could not add that channel."));
        return;
      }
      setChannelName("");
      setChannelTarget("");
      router.refresh();
    } finally {
      setBusy(false);
    }
  }

  async function addRule(type: string) {
    const response = await fetch("/api/alerts", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ type, projectId }),
    });
    if (!response.ok) setError(await readError(response, "Could not add that rule."));
    router.refresh();
  }

  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-8 px-4 py-8">
      <Section
        title="Where alerts go"
        description="Slack incoming webhooks and email addresses. Every channel gets every alert for this project."
      >
        {canWrite && (
          <div className="flex flex-col gap-2 rounded-lg border border-line surface-panel p-4 sm:flex-row sm:items-end">
            <label className="flex flex-col gap-1">
              <span className="text-xs font-medium tracking-wide text-muted uppercase">Type</span>
              <select
                value={channelType}
                onChange={(event) => setChannelType(event.target.value as "slack" | "email")}
                className="h-9 rounded-md border border-line surface-raised px-2 text-sm text-strong"
              >
                <option value="slack">Slack</option>
                <option value="email">Email</option>
              </select>
            </label>
            <label className="flex flex-1 flex-col gap-1">
              <span className="text-xs font-medium tracking-wide text-muted uppercase">Name</span>
              <input
                value={channelName}
                onChange={(event) => setChannelName(event.target.value)}
                placeholder="#engineering"
                className="h-9 rounded-md border border-line surface-raised px-2 text-sm text-strong"
              />
            </label>
            <label className="flex flex-[2] flex-col gap-1">
              <span className="text-xs font-medium tracking-wide text-muted uppercase">
                {channelType === "slack" ? "Webhook URL" : "Email address"}
              </span>
              <input
                value={channelTarget}
                onChange={(event) => setChannelTarget(event.target.value)}
                placeholder={
                  channelType === "slack"
                    ? "https://hooks.slack.com/services/…"
                    : "oncall@example.com"
                }
                className="h-9 rounded-md border border-line surface-raised px-2 font-mono text-xs text-strong"
              />
            </label>
            <Button
              variant="primary"
              loading={busy}
              disabled={!channelName.trim() || !channelTarget.trim()}
              onClick={addChannel}
            >
              Add
            </Button>
          </div>
        )}
        <ErrorNote>{error}</ErrorNote>

        {channels.length === 0 ? (
          <p className="text-sm text-muted">
            No channels yet. Alerts are recorded but not delivered anywhere.
          </p>
        ) : (
          <ul className="overflow-hidden rounded-lg border border-line surface-panel">
            {channels.map((channel) => (
              <li
                key={channel.id}
                className="flex items-center gap-3 border-b border-line-soft px-4 py-2.5 last:border-b-0"
              >
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm text-strong">{channel.name}</span>
                  <span className="block truncate font-mono text-[11px] text-muted">
                    {channel.type} · {channel.target ?? "—"}
                  </span>
                </span>
                {canWrite && (
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={async () => {
                      await fetch(`/api/channels/${channel.id}`, { method: "DELETE" });
                      router.refresh();
                    }}
                  >
                    Remove
                  </Button>
                )}
              </li>
            ))}
          </ul>
        )}
      </Section>

      <Section title="Rules" description="Each rule has a cooldown, so one problem pages you once.">
        {canWrite && (
          <div className="flex flex-wrap gap-2">
            {Object.entries(ALERT_LABEL)
              .filter(([type]) => !rules.some((rule) => rule.type === type))
              .map(([type, label]) => (
                <Button key={type} size="sm" onClick={() => addRule(type)}>
                  + {label}
                </Button>
              ))}
          </div>
        )}

        {rules.length === 0 ? (
          <EmptyState
            title="No alert rules"
            description="Add one above and Hookwell will tell you when deliveries start failing."
          />
        ) : (
          <ul className="overflow-hidden rounded-lg border border-line surface-panel">
            {rules.map((rule) => (
              <li
                key={rule.id}
                className="flex items-center gap-3 border-b border-line-soft px-4 py-2.5 last:border-b-0"
              >
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm text-strong">
                    {ALERT_LABEL[rule.type] ?? rule.type}
                  </span>
                  <span className="block font-mono text-[11px] text-muted">
                    {rule.type === "error_rate" && `above ${Math.round(rule.threshold * 100)}% · `}
                    {rule.type === "endpoint_down" && `after ${rule.threshold} min quiet · `}
                    window {rule.windowMinutes}m · cooldown {rule.cooldownMinutes}m
                    {rule.lastFiredAt && ` · last fired ${formatRelative(rule.lastFiredAt)}`}
                  </span>
                </span>
                {canWrite && (
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={async () => {
                      await fetch(`/api/alerts/${rule.id}`, { method: "DELETE" });
                      router.refresh();
                    }}
                  >
                    Remove
                  </Button>
                )}
              </li>
            ))}
          </ul>
        )}
      </Section>

      {events.length > 0 && (
        <Section title="Recent alerts">
          <ul className="overflow-hidden rounded-lg border border-line surface-panel">
            {events.slice(0, 15).map((event) => (
              <li
                key={event.id}
                className="flex items-center gap-3 border-b border-line-soft px-4 py-2.5 last:border-b-0"
              >
                <span
                  aria-hidden="true"
                  className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                    event.severity === "critical"
                      ? "bg-[var(--color-rose-signal)]"
                      : "bg-[var(--color-signal-500)]"
                  }`}
                />
                <span className="min-w-0 flex-1 truncate text-sm text-body">{event.title}</span>
                <span className="shrink-0 font-mono text-[11px] text-muted">
                  {formatRelative(event.createdAt)}
                </span>
              </li>
            ))}
          </ul>
        </Section>
      )}
    </div>
  );
}

/* ── Profile ───────────────────────────────────────────────────────────── */

export function ProfileView({
  user,
}: {
  user: { name: string; email: string; isBootstrap: boolean };
}) {
  const router = useRouter();
  const [name, setName] = useState(user.name);
  const [email, setEmail] = useState(user.email);
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);

  async function saveProfile() {
    setBusy(true);
    setError(null);
    setSaved(null);
    try {
      const response = await fetch("/api/me", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: name.trim(), email: email.trim() }),
      });
      if (!response.ok) {
        setError(await readError(response, "Could not save your profile."));
        return;
      }
      setSaved("Profile saved.");
      router.refresh();
    } finally {
      setBusy(false);
    }
  }

  async function changePassword() {
    setBusy(true);
    setError(null);
    setSaved(null);
    try {
      const response = await fetch("/api/me/password", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          currentPassword: currentPassword || undefined,
          newPassword,
        }),
      });
      if (!response.ok) {
        setError(await readError(response, "Could not change your password."));
        return;
      }
      setCurrentPassword("");
      setNewPassword("");
      setSaved("Password changed.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mx-auto flex w-full max-w-lg flex-col gap-8 px-4 py-8">
      <Section title="Your profile">
        <div className="flex flex-col gap-3 rounded-lg border border-line surface-panel p-4">
          <Input
            label="Name"
            name="profileName"
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
          <Input
            label="Email"
            name="profileEmail"
            type="email"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
          />
          <div>
            <Button variant="primary" loading={busy} onClick={saveProfile}>
              Save profile
            </Button>
          </div>
        </div>
      </Section>

      <Section
        title="Password"
        description={
          user.isBootstrap
            ? "This account was created from your admin token. Set a password to sign in with email too."
            : undefined
        }
      >
        <div className="flex flex-col gap-3 rounded-lg border border-line surface-panel p-4">
          {!user.isBootstrap && (
            <Input
              label="Current password"
              name="currentPassword"
              type="password"
              autoComplete="current-password"
              value={currentPassword}
              onChange={(event) => setCurrentPassword(event.target.value)}
            />
          )}
          <Input
            label="New password"
            name="newPassword"
            type="password"
            autoComplete="new-password"
            value={newPassword}
            onChange={(event) => setNewPassword(event.target.value)}
            hint="At least 10 characters."
          />
          <div>
            <Button
              variant="primary"
              loading={busy}
              disabled={!newPassword}
              onClick={changePassword}
            >
              Change password
            </Button>
          </div>
        </div>
      </Section>

      {saved && <p className="font-mono text-xs text-[var(--color-verdant-500)]">{saved}</p>}
      <ErrorNote>{error}</ErrorNote>
    </div>
  );
}
