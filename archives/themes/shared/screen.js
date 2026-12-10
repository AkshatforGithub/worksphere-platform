// Renders the same mock WorkSphere screen into every theme preview.
// Synthetic data only.
(function () {
  const cols = [
    { name: "To do", tasks: [
      { key: "WS-142", title: "Draft Q1 onboarding checklist", pri: "low", due: "Dec 18", who: "PR" },
      { key: "WS-145", title: "Invite design contractors to Acme org", pri: "med", due: "Dec 20", who: "JK" },
    ]},
    { name: "In progress", tasks: [
      { key: "WS-131", title: "Workflow rule: auto-assign reviewer on PR label", pri: "high", due: "Dec 09", late: true, who: "AS" },
      { key: "WS-138", title: "Milestone burndown widget", pri: "med", due: "Dec 14", who: "ML", conflict: true },
    ]},
    { name: "Review", tasks: [
      { key: "WS-127", title: "Audit log export to CSV", pri: "med", due: "Dec 12", who: "RV" },
    ]},
    { name: "Done", tasks: [
      { key: "WS-119", title: "Org-level role permissions matrix", pri: "high", due: "Dec 02", who: "AS" },
      { key: "WS-121", title: "Email digest for overdue tasks", pri: "low", due: "Dec 04", who: "PR" },
    ]},
  ];
  const pri = { high: "High", med: "Medium", low: "Low" };

  const card = (t) => `
    <article class="card${t.conflict ? " conflict" : ""}" tabindex="0">
      <div class="key">${t.key}</div>
      <div class="title">${t.title}</div>
      <div class="meta">
        <span class="badge ${t.pri}">${pri[t.pri]}</span>
        <span class="due${t.late ? " late" : ""}">${t.late ? "Overdue · " : ""}${t.due}</span>
        <span class="avatar" aria-label="Assignee ${t.who}">${t.who}</span>
      </div>
      ${t.conflict ? '<div class="conflict-note">⚠ Edited by Jay 4s ago — review changes before saving</div>' : ""}
    </article>`;

  document.body.insertAdjacentHTML("afterbegin", `
  <div class="app">
    <aside class="sidebar" aria-label="Primary">
      <div class="brand"><div class="brand-mark">W</div><span class="brand-name">WorkSphere</span></div>
      <button class="org-switch" aria-haspopup="listbox">
        <span>Acme Robotics<small>Project manager</small></span><span aria-hidden="true">▾</span>
      </button>
      <div>
        <div class="nav-label">Workspace</div>
        <ul class="nav">
          <li><a href="#">⌂ Home</a></li>
          <li><a href="#">✓ My tasks <span class="count">7</span></a></li>
          <li><a href="#">⟲ Workflows</a></li>
          <li><a href="#">◔ Analytics</a></li>
          <li><a href="#">☰ Audit log</a></li>
        </ul>
      </div>
      <div>
        <div class="nav-label">Projects</div>
        <ul class="nav">
          <li><a href="#" aria-current="page"><span class="dot" style="background:var(--accent)"></span> Platform v2 <span class="count">24</span></a></li>
          <li><a href="#"><span class="dot" style="background:var(--ok)"></span> Customer portal <span class="count">11</span></a></li>
          <li><a href="#"><span class="dot" style="background:var(--warn)"></span> Data migration <span class="count">6</span></a></li>
        </ul>
      </div>
      <div class="sidebar-foot"><span class="avatar" style="margin:0">AS</span><span>Asha S.</span></div>
    </aside>

    <div class="main">
      <header class="topbar">
        <nav class="crumbs" aria-label="Breadcrumb">Acme Robotics / Projects / <strong>Platform v2</strong></nav>
        <input class="search" type="search" placeholder="Search tasks, people, docs…" aria-label="Search">
        <button class="btn">🔔 3</button>
      </header>

      <main class="content" id="main">
        <section>
          <div class="project-head">
            <div>
              <h1>Platform v2</h1>
              <p>Rebuild core workflows · 24 open tasks · 5 members</p>
            </div>
            <div class="actions">
              <button class="btn">Filter</button>
              <button class="btn btn-danger">Archive</button>
              <button class="btn btn-primary">+ New task</button>
            </div>
          </div>
          <div class="milestone">
            <strong>Milestone · Beta launch</strong>
            <div class="progress" role="progressbar" aria-valuenow="62" aria-valuemin="0" aria-valuemax="100"><span></span></div>
            <span>62%</span><span style="color:var(--text-muted)">due Jan 15</span>
          </div>
          <div class="board">
            ${cols.map(c => `<div class="column"><h3>${c.name}<span>${c.tasks.length}</span></h3>${c.tasks.map(card).join("")}</div>`).join("")}
          </div>
        </section>

        <aside>
          <section class="panel assistant">
            <h2>Assistant <span class="badge ai">AI · beta</span></h2>
            <div class="answer">2 tasks in <b>Platform v2</b> are at risk: WS-131 is overdue by 1 day and WS-138 has a pending edit conflict.</div>
            <div class="sources">Sources: <a href="#">WS-131</a>, <a href="#">WS-138</a>, <a href="#">activity log</a> · 👍 👎</div>
            <form onsubmit="return false"><input placeholder="Ask about this project…" aria-label="Ask the assistant"><button class="btn btn-primary">Ask</button></form>
          </section>

          <section class="panel">
            <h2>Quick task</h2>
            <div class="field"><label for="qt">Title</label><input id="qt" value="Fix login redirect"></div>
            <div class="field invalid"><label for="qd">Due date</label><input id="qd" value="2026-13-40" aria-invalid="true" aria-describedby="qd-err"><span class="error" id="qd-err">Enter a valid date</span></div>
            <div class="field"><label for="qa">Assignee</label><select id="qa"><option>Asha S.</option><option>Jay K.</option></select></div>
          </section>

          <section class="panel">
            <h2>Activity</h2>
            <ul class="timeline">
              <li><span><b>Jay</b> moved WS-138 to In progress</span><time>4s</time></li>
              <li><span><b>Rule</b> auto-assigned Ravi to WS-127</span><time>12m</time></li>
              <li><span><b>Mina</b> commented on WS-131</span><time>1h</time></li>
              <li><span><b>Asha</b> completed WS-119</span><time>3h</time></li>
            </ul>
          </section>
        </aside>
      </main>
    </div>
  </div>
  <button class="btn theme-toggle" id="toggle">◐ Toggle light/dark</button>`);

  const root = document.documentElement;
  const params = new URLSearchParams(location.search);
  if (params.get("mode")) root.dataset.mode = params.get("mode");
  document.getElementById("toggle").addEventListener("click", () => {
    root.dataset.mode = root.dataset.mode === "dark" ? "light" : "dark";
  });
})();
