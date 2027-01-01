// Shared access to X's own web API from the content script (isolated world), using the logged-in session.
// Query ids, feature flags and the bearer token come from lists-bridge.js, which runs in the page's main world.

const ttSleep = (ms, signal) => new Promise((resolve, reject) => {
  if (signal?.aborted) return reject(signal.reason);
  const finish = () => {
    signal?.removeEventListener("abort", abort);
    resolve();
  };
  const timer = setTimeout(finish, ms);
  const abort = () => {
    clearTimeout(timer);
    signal.removeEventListener("abort", abort);
    reject(signal.reason);
  };
  signal?.addEventListener("abort", abort, { once: true });
});

let ttOpsCache = null; // { bearer, ops } merged over every bridge response
let ttOpsPending = null;

function ttFetchOps() {
  if (ttOpsPending) return ttOpsPending;
  const request = new Promise((resolve, reject) => {
    const cleanup = () => {
      clearTimeout(timer);
      document.removeEventListener("tt-ops-response", onResponse);
    };
    const onResponse = (e) => {
      cleanup();
      try {
        const data = JSON.parse(e.detail);
        if (!data || typeof data.bearer !== "string" || !data.ops || typeof data.ops !== "object") {
          throw new Error("X 的接口信息格式无效，请刷新页面后重试");
        }
        resolve(data);
      } catch (err) {
        reject(err);
      }
    };
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error("无法读取 X 的接口信息，请刷新页面后重试"));
    }, 5000);
    document.addEventListener("tt-ops-response", onResponse);
    document.dispatchEvent(new CustomEvent("tt-ops-request"));
  });
  const pending = request.finally(() => {
    if (ttOpsPending === pending) ttOpsPending = null;
  });
  ttOpsPending = pending;
  return pending;
}

// Resolves with { bearer, ops } once every operation in `needed` is known.
async function ttGetOps(needed = [], refresh = false) {
  if (refresh || !ttOpsCache || !needed.every((n) => ttOpsCache.ops[n])) {
    const data = await ttFetchOps();
    if (data.bearer) ttOpsCache = { bearer: data.bearer, ops: { ...ttOpsCache?.ops, ...data.ops } };
  }
  const missing = needed.filter((n) => !ttOpsCache?.ops[n]);
  if (!ttOpsCache || missing.length) throw new Error("没有找到接口 " + missing.join("、") + "，请刷新页面后重试");
  return ttOpsCache;
}

function ttHeaders(bearer) {
  return {
    authorization: "Bearer " + bearer,
    "x-csrf-token": document.cookie.match(/ct0=([^;]+)/)?.[1] || "",
    "x-twitter-auth-type": "OAuth2Session",
    "x-twitter-active-user": "yes",
  };
}

// Error carrying the HTTP status and, for 429, when the rate limit resets (epoch seconds).
function ttHttpError(res, json) {
  const detail = json?.errors?.[0];
  const err = new Error(detail?.message || "HTTP " + res.status);
  err.status = res.status;
  err.resetAt = Number(res.headers.get("x-rate-limit-reset")) || 0;
  if (Number.isInteger(detail?.code)) err.apiCode = detail.code;
  return err;
}

// X's app-frame site no longer exposes the webpack operation registry. The public profile
// shell carries the current Relay ID and defaults. Keep them only in this isolated world.
let ttProfilePending = null;
async function ttProfileOperation(handle) {
  if (!ttProfilePending) {
    ttProfilePending = (async () => {
      const res = await fetch("/" + handle, {
        credentials: "omit", redirect: "error", headers: { Accept: "text/html" },
      });
      if (!res.ok) throw ttHttpError(res);
      const config = ttProfileConfig(await res.text());
      if (!config) throw new Error("无法读取 X 的接口信息，请刷新页面后重试");
      return config;
    })().catch(error => {
      ttProfilePending = null;
      throw error;
    });
  }
  return ttProfilePending;
}

async function ttWebProfile(handle, signal) {
  if (!/^[a-zA-Z0-9_]{1,15}$/.test(handle)) throw new Error("账号信息已变化，请刷新页面后重试");
  const viewer = ttOwnId();
  const op = await ttProfileOperation(handle);
  if (viewer !== ttOwnId()) throw new Error("登录账号已变化，请刷新页面后重试");
  const variables = { ...op.vars, screenName: handle };
  // This Relay provider describes the actual viewer, not an experiment. The public
  // bootstrap is anonymous. Never override any unrelated feature switches.
  const loggedIn = "__relay_internal__pv__xclientsfeaturesappviewerisloggedinrelayprovider";
  if (Object.hasOwn(variables, loggedIn)) variables[loggedIn] = Boolean(viewer);
  const params = new URLSearchParams({ variables: JSON.stringify(variables) });
  const res = await fetch("https://api.x.com/graphql/" + op.opId + "/UserByScreenName?" + params, {
    credentials: "include", redirect: "error", cache: "no-store", signal, headers: ttHeaders(op.bearer),
  });
  const json = await res.json().catch(() => null);
  if (res.status === 404) ttProfilePending = null;
  if (!res.ok || !json || json.errors?.length) throw ttHttpError(res, json);
  if (viewer !== ttOwnId()) throw new Error("登录账号已变化，请刷新页面后重试");
  return { data: { user: { result: ttProfileResult(json, handle) } }, webViewer: viewer };
}

// opts.retry = false: throw on 429 instead of waiting and retrying (for background fetches).
// opts.allowPartial = true: only the list overview's known DecodeException can retain query data.
// Members and all mutations remain strict; ttFetchLists must still verify usable list records.
async function ttGql(name, variables, mutation, opts = {}) {
  if (!mutation && name === "UserByScreenName" && document.querySelector?.("[data-app-frame]")) {
    opts.signal?.throwIfAborted();
    return ttWebProfile(variables.screen_name, opts.signal);
  }
  const { ops, bearer } = await ttGetOps([name], mutation && /^List(?:Add|Remove)Member$/.test(name));
  const op = ops[name];
  // Feature names are not feature values. Preserve X's false flags; do not opt into
  // unknown experimental response schemas when the initial state has no value.
  const features = Object.fromEntries(op.features.map((f) => [f, op.featureValues?.[f] === true]));
  const fieldToggles = Object.fromEntries(op.toggles.map((f) => [f, false]));

  const headers = ttHeaders(bearer);
  for (let attempt = 0; ; attempt++) {
    opts.signal?.throwIfAborted();
    let res;
    if (mutation) {
      res = await fetch("/i/api/graphql/" + op.id + "/" + name, {
        method: "POST",
        credentials: "include",
        signal: opts.signal,
        headers: { ...headers, "content-type": "application/json" },
        body: JSON.stringify({ variables, features, fieldToggles, queryId: op.id }),
      });
    } else {
      const params = new URLSearchParams({
        variables: JSON.stringify(variables),
        features: JSON.stringify(features),
        fieldToggles: JSON.stringify(fieldToggles),
      });
      res = await fetch("/i/api/graphql/" + op.id + "/" + name + "?" + params, { credentials: "include", headers, signal: opts.signal });
    }
    if (res.status === 429) {
      if (opts.retry === false || attempt >= 5) throw ttHttpError(res);
      await ttSleep(30000, opts.signal);
      continue;
    }
    const json = await res.json().catch(() => null);
    if (!res.ok || !json) throw ttHttpError(res, json);
    // Even a partial GraphQL response can mean a mutation failed. Never remove a source-list member after it.
    const partialLists = opts.allowPartial && !mutation && name === "ListsManagementPageTimeline" && json.data &&
      json.errors?.every(error => /\bDecodeException\b/.test(error.message || ""));
    if (json.errors?.length && !partialLists) throw ttHttpError(res, json);
    return json;
  }
}

// POST to a v1.1 REST endpoint (e.g. "friendships/create.json") with a form body; resolves with the parsed JSON.
async function ttRestPost(path, form, webViewer) {
  // Bind the write to the transport used by the verified read. Never replay a POST on another host.
  const modern = webViewer !== undefined;
  const op = modern ? await ttProfilePending : await ttGetOps();
  if (modern && (!op || !webViewer || webViewer !== ttOwnId())) throw new Error("登录账号已变化，请刷新页面后重试");
  if (modern && path === "friendships/update.json") form = { id: form.user_id, device: form.device };
  const base = modern ? "https://api.x.com/1.1/" : "/i/api/1.1/";
  const res = await fetch(base + path, {
    redirect: "error",
    method: "POST",
    credentials: "include",
    headers: { ...ttHeaders(op.bearer), "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(form),
  });
  const json = await res.json().catch(() => null);
  if (!res.ok || !json || json.errors?.length) throw ttHttpError(res, json);
  return json;
}

function ttOwnId() {
  return decodeURIComponent(document.cookie.match(/twid=([^;]+)/)?.[1] || "").replace(/^u=/, "");
}

function ttWalk(node, visit) {
  if (node && typeof node === "object") {
    visit(node);
    for (const k in node) ttWalk(node[k], visit);
  }
}

// Resolves with { lists, partial }. X can return list records plus an unrelated strato DecodeException.
// Keep validated records and report the partial result. Errors without usable lists still fail.
async function ttFetchLists() {
  const json = await ttGql("ListsManagementPageTimeline", { count: 100 }, false, { allowPartial: true });
  const me = ttOwnId();
  const seen = new Map();
  ttWalk(json, (o) => {
    if (o.__typename === "TimelineTwitterList" && typeof o.list?.id_str === "string" && o.list.id_str && typeof o.list.name === "string") {
      const l = o.list;
      seen.set(l.id_str, {
        id: l.id_str,
        name: l.name,
        count: l.member_count,
        mine: l.user_results?.result?.rest_id === me,
      });
    }
  });
  if (json.errors?.length && !seen.size) throw new Error(json.errors[0].message || "无法读取列表");
  return { lists: [...seen.values()], partial: !!json.errors?.length };
}
