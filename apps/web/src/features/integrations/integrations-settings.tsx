"use client";

import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { Badge, Card } from "@/components/ui/feedback";
import type { ActionResult } from "@/lib/action-result";
import { TOKEN_SCOPES, type ApiToken, type IntegrationsOverview, type NewApiToken, type TokenScope } from "./types";

type Props = {
  initial: IntegrationsOverview;
  setEmailAction: (input: { emailNotifications: boolean }) => Promise<ActionResult<{ emailNotifications: boolean }>>;
  rotateFeedAction: () => Promise<ActionResult<{ url: string }>>;
  revokeFeedAction: () => Promise<ActionResult<{ revoked: true }>>;
  createTokenAction: (input: { name: string; scopes: TokenScope[]; expiresInDays: number }) => Promise<ActionResult<NewApiToken>>;
  revokeTokenAction: (input: { id: string }) => Promise<ActionResult<{ id: string }>>;
};

const date = (iso: string | null) => (iso ? new Date(iso).toISOString().slice(0, 10) : "never");
const EMAIL_DRIVER_TEXT = { off: "switched off on this server", log: "written to the server log (development)", smtp: "sent through SMTP", resend: "sent through Resend" } as const;

/** A secret shown once, with a copy button. */
function Secret({ label, value }: { label: string; value: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="mt-2 border border-accent bg-accent-soft p-2">
      <p className="text-xs text-strong">{label} — copy it now, it won&apos;t be shown again.</p>
      <div className="mt-1 flex items-center gap-2">
        <code className="min-w-0 flex-1 break-all font-mono text-xs" aria-label={label}>
          {value}
        </code>
        <Button
          variant="secondary"
          onClick={() =>
            void navigator.clipboard
              ?.writeText(value)
              .then(() => setCopied(true))
              .catch(() => undefined)
          }
        >
          {copied ? "copied" : "copy"}
        </Button>
      </div>
    </div>
  );
}

export function IntegrationsSettings({ initial, setEmailAction, rotateFeedAction, revokeFeedAction, createTokenAction, revokeTokenAction }: Props) {
  const [email, setEmail] = useState(initial.emailNotifications);
  const [feed, setFeed] = useState(initial.calendarFeed);
  const [feedUrl, setFeedUrl] = useState<string | null>(null);
  const [tokens, setTokens] = useState<ApiToken[]>(initial.tokens);
  const [created, setCreated] = useState<NewApiToken | null>(null);
  const [name, setName] = useState("");
  const [scopes, setScopes] = useState<Set<TokenScope>>(new Set(["tasks:read", "knowledge:read"]));
  const [days, setDays] = useState(30);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [pending, start] = useTransition();

  const run = <T,>(key: string, fn: () => Promise<ActionResult<T>>, then: (data: T) => void) =>
    start(async () => {
      setErrors((e) => ({ ...e, [key]: "" }));
      const res = await fn();
      if (res.ok) return then(res.data);
      setErrors((e) => ({ ...e, [key]: res.fieldErrors ? (Object.values(res.fieldErrors)[0] ?? res.message) : res.message }));
    });
  const errorFor = (key: string) =>
    errors[key] ? (
      <p role="alert" className="mt-2 text-sm text-danger">
        {errors[key]}
      </p>
    ) : null;

  return (
    <div className="grid gap-5 lg:grid-cols-2">
      <Card>
        <h2 className="font-semibold text-strong">email</h2>
        <p className="mt-1 text-sm text-muted">Assignments, due-date reminders and invitations. Email is {EMAIL_DRIVER_TEXT[initial.email.driver]}.</p>
        <label className="mt-3 flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={email}
            disabled={pending}
            onChange={(e) => {
              const next = e.target.checked;
              run("email", () => setEmailAction({ emailNotifications: next }), (d) => setEmail(d.emailNotifications));
            }}
          />
          Email me about tasks assigned to me and due dates
        </label>
        {errorFor("email")}
      </Card>

      <Card>
        <div className="flex items-center gap-2">
          <h2 className="font-semibold text-strong">calendar</h2>
          <Badge tone={feed.active ? "ok" : "neutral"}>{feed.active ? "link active" : "no link"}</Badge>
        </div>
        <p className="mt-1 text-sm text-muted">Subscribe in Google Calendar, Outlook or Apple Calendar to see your open tasks and milestones by due date. Read-only.</p>
        {feed.active ? <p className="mt-2 text-xs text-muted">created {date(feed.createdAt)} · last read {date(feed.lastUsedAt)}</p> : null}
        {feedUrl ? <Secret label="Calendar link" value={feedUrl} /> : null}
        <div className="mt-3 flex flex-wrap gap-2">
          <Button
            variant="secondary"
            loading={pending}
            onClick={() =>
              run("feed", rotateFeedAction, (d) => {
                setFeedUrl(d.url);
                setFeed({ active: true, createdAt: new Date().toISOString(), lastUsedAt: null });
              })
            }
          >
            {feed.active ? "replace link" : "create link"}
          </Button>
          {feed.active ? (
            <Button
              variant="danger"
              disabled={pending}
              onClick={() =>
                run("feed", revokeFeedAction, () => {
                  setFeedUrl(null);
                  setFeed({ active: false, createdAt: null, lastUsedAt: null });
                })
              }
            >
              turn off
            </Button>
          ) : null}
        </div>
        {feed.active && !feedUrl ? <p className="mt-2 text-xs text-muted">Lost the link? Replace it; the old one stops working.</p> : null}
        {errorFor("feed")}
      </Card>

      <Card className="lg:col-span-2">
        <div className="flex items-center gap-2">
          <h2 className="font-semibold text-strong">ai clients (mcp)</h2>
          <Badge tone={initial.mcp.enabled ? "ok" : "neutral"}>{initial.mcp.enabled ? "on" : "switched off"}</Badge>
        </div>
        <p className="mt-1 text-sm text-muted">
          Connect an MCP client to <code className="font-mono text-xs text-strong">{initial.mcp.url}</code> with a token. It can only do what the token&apos;s scopes and your role allow, and anything that would change data arrives as a proposal you confirm on the project board.
        </p>

        {created ? (
          <>
            <Secret label="Access token" value={created.token} />
            <pre className="mt-2 overflow-x-auto border border-line bg-bg p-2 font-mono text-xs">{`{
  "mcpServers": {
    "worksphere": {
      "type": "http",
      "url": "${initial.mcp.url}",
      "headers": { "Authorization": "Bearer ${created.token}" }
    }
  }
}`}</pre>
          </>
        ) : null}

        <form
          className="mt-3 grid gap-3 border-t border-line pt-3 md:grid-cols-[1fr_auto]"
          onSubmit={(e) => {
            e.preventDefault();
            run("token", () => createTokenAction({ name: name.trim(), scopes: [...scopes], expiresInDays: days }), (d) => {
              setCreated(d);
              setTokens((list) => [{ id: d.id, name: d.name, scopes: d.scopes, createdAt: new Date().toISOString(), expiresAt: d.expiresAt, lastUsedAt: null }, ...list]);
              setName("");
            });
          }}
        >
          <div className="flex flex-col gap-3">
            <label className="flex flex-col gap-1 text-xs text-muted">
              token name
              <input value={name} onChange={(e) => setName(e.target.value)} maxLength={60} placeholder="e.g. desktop assistant" className="border border-line bg-bg px-2 py-1.5 text-sm text-text" />
            </label>
            <fieldset>
              <legend className="text-xs text-muted">scopes</legend>
              <div className="mt-1 grid gap-1 sm:grid-cols-2">
                {TOKEN_SCOPES.map(({ scope, label }) => (
                  <label key={scope} className="flex items-center gap-2 text-sm">
                    <input
                      type="checkbox"
                      checked={scopes.has(scope)}
                      onChange={() =>
                        setScopes((s) => {
                          const next = new Set(s);
                          if (next.has(scope)) next.delete(scope);
                          else next.add(scope);
                          return next;
                        })
                      }
                    />
                    <span>
                      <span className="font-mono text-xs text-accent">{scope}</span> {label}
                    </span>
                  </label>
                ))}
              </div>
            </fieldset>
          </div>
          <div className="flex flex-col justify-end gap-2">
            <label className="flex flex-col gap-1 text-xs text-muted">
              expires after
              <select value={days} onChange={(e) => setDays(Number(e.target.value))} className="border border-line bg-bg px-2 py-1.5 text-sm text-text">
                {[7, 30, 90].map((d) => (
                  <option key={d} value={d}>
                    {d} days
                  </option>
                ))}
              </select>
            </label>
            <Button type="submit" variant="primary" loading={pending} loadingText="creating…" disabled={!initial.mcp.enabled || !name.trim() || scopes.size === 0}>
              create token
            </Button>
          </div>
        </form>
        {errorFor("token")}

        {tokens.length ? (
          <ul aria-label="Access tokens" className="mt-3 divide-y divide-line border-t border-line">
            {tokens.map((t) => (
              <li key={t.id} className="flex flex-wrap items-center gap-2 py-2 text-sm">
                <span className="font-semibold text-strong">{t.name}</span>
                <span className="font-mono text-xs text-muted">{t.scopes.join(" ")}</span>
                <span className="ml-auto text-xs text-muted">
                  expires {date(t.expiresAt)} · last used {date(t.lastUsedAt)}
                </span>
                <Button variant="ghost" aria-label={`revoke ${t.name}`} disabled={pending} onClick={() => run("token", () => revokeTokenAction({ id: t.id }), () => setTokens((list) => list.filter((x) => x.id !== t.id)))}>
                  revoke
                </Button>
              </li>
            ))}
          </ul>
        ) : null}
      </Card>
    </div>
  );
}
