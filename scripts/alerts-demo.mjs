/**
 * Simulate alert subscription flows against a running Worker.
 *
 * Usage (PowerShell):
 *   $env:CANASTA_BASE="http://127.0.0.1:8787"
 *   $env:CANASTA_JWT="<supabase access token>"
 *   node scripts/alerts-demo.mjs trial
 *   node scripts/alerts-demo.mjs paid
 *   node scripts/alerts-demo.mjs notify
 *   node scripts/alerts-demo.mjs notify-up
 *   node scripts/alerts-demo.mjs expire
 *   node scripts/alerts-demo.mjs reset
 *   node scripts/alerts-demo.mjs status
 *
 * Requires ALERTS_DEMO=true on the Worker and migration 20260725_alerts_demo.sql.
 */

const base = String(process.env.CANASTA_BASE || "http://127.0.0.1:8787").replace(/\/$/, "");
const jwt = String(process.env.CANASTA_JWT || "").trim();
const actionArg = String(process.argv[2] || "status").toLowerCase();

const ACTION_MAP = {
  status: null,
  trial: "demo_trial",
  paid: "demo_paid",
  expire: "demo_expire",
  reset: "demo_reset",
  notify: "demo_notify",
  "notify-up": "demo_notify",
};

async function main() {
  if (!jwt) {
    console.error("Missing CANASTA_JWT (Supabase access token of a logged-in user).");
    process.exit(1);
  }
  if (!(actionArg in ACTION_MAP)) {
    console.error("Unknown action. Use: status|trial|paid|notify|notify-up|expire|reset");
    process.exit(1);
  }

  if (ACTION_MAP[actionArg]) {
    const body = { action: ACTION_MAP[actionArg] };
    if (actionArg === "notify-up") body.direction = "up";
    if (actionArg === "notify" || actionArg === "notify-up") body.pct = 5;
    const res = await fetch(`${base}/api/me/alerts`, {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
        Authorization: `Bearer ${jwt}`,
      },
      body: JSON.stringify(body),
    });
    const data = await res.json().catch(() => ({}));
    console.log(JSON.stringify({ http: res.status, ...data }, null, 2));
    if (!res.ok) process.exit(1);
  }

  const st = await fetch(`${base}/api/me/alerts`, {
    headers: {
      Accept: "application/json",
      Authorization: `Bearer ${jwt}`,
    },
  });
  const status = await st.json().catch(() => ({}));
  console.log(
    JSON.stringify(
      {
        http: st.status,
        alerts_demo: status.alerts_demo,
        subscription: status.subscription,
        product_prefs: status.product_prefs,
        recent: status.recent,
      },
      null,
      2,
    ),
  );
  if (!st.ok) process.exit(1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
