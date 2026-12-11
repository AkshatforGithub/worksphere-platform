/**
 * Email content. Plain text first (some people read mail that way), with a
 * matching simple HTML part. Everything from the database is escaped.
 */
const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

export type RenderedEmail = { subject: string; text: string; html: string };

function layout(opts: { heading: string; lines: string[]; action: { label: string; url: string }; footer: string }): Omit<RenderedEmail, "subject"> {
  const text = [opts.heading, "", ...opts.lines, "", `${opts.action.label}: ${opts.action.url}`, "", "--", opts.footer].join("\n");
  const html = `<!doctype html><html><body style="font-family:ui-monospace,Menlo,Consolas,monospace;background:#0b0f0c;color:#d7e3d9;padding:24px">
<div style="max-width:560px;margin:0 auto;border:1px solid #23332a;padding:20px">
<p style="color:#7ee2a8;margin:0 0 12px">~/ worksphere</p>
<h1 style="font-size:16px;margin:0 0 12px">${escapeHtml(opts.heading)}</h1>
${opts.lines.map((l) => `<p style="margin:0 0 8px">${escapeHtml(l)}</p>`).join("\n")}
<p style="margin:16px 0"><a href="${escapeHtml(opts.action.url)}" style="color:#0b0f0c;background:#7ee2a8;padding:8px 12px;text-decoration:none">${escapeHtml(opts.action.label)}</a></p>
<p style="color:#7d8f84;font-size:12px;margin:16px 0 0">${escapeHtml(opts.footer)}</p>
</div></body></html>`;
  return { text, html };
}

export function notificationEmail(n: { title: string; body: string; orgName: string; url: string; settingsUrl: string }): RenderedEmail {
  return {
    subject: `[${n.orgName}] ${n.title}`.slice(0, 200),
    ...layout({
      heading: n.title,
      lines: [n.body],
      action: { label: "Open in WorkSphere", url: n.url },
      footer: `You get these emails about work assigned to you in ${n.orgName}. Turn them off at ${n.settingsUrl}`,
    }),
  };
}

export function invitationEmail(i: { orgName: string; inviterName: string; role: string; url: string; expiresOn: string }): RenderedEmail {
  const role = i.role === "project_manager" ? "a project manager" : i.role === "auditor" ? "an auditor (read-only)" : "a member";
  return {
    subject: `${i.inviterName} invited you to ${i.orgName} on WorkSphere`.slice(0, 200),
    ...layout({
      heading: `Join ${i.orgName} on WorkSphere`,
      lines: [`${i.inviterName} invited you to join ${i.orgName} as ${role}.`, `The invitation is valid until ${i.expiresOn}.`],
      action: { label: "Open WorkSphere", url: i.url },
      footer: "If you weren't expecting this, you can ignore this email.",
    }),
  };
}
