const test = require("node:test");
const assert = require("node:assert/strict");
const { load } = require("./helpers");
const helpers = load("src/settings.js", ["ttProfileConfig", "ttProfileResult", "ttParseUser", "ttAuthorBadges"]);
const loggedIn = "__relay_internal__pv__xclientsfeaturesappviewerisloggedinrelayprovider";

function shell(overrides = {}) {
  const config = {
    bearer: "Bearer test-only", graphqlUrl: "https://api.x.com/graphql",
    opId: "demo-operation", opName: "UserByScreenName",
    staticVars: { screenName: "First", withIdentity: false, [loggedIn]: false,
      __relay_internal__pv__other: false, private: "ignore", unknown: true },
    ...overrides,
  };
  return '<script nonce="example">bootstrap(' + JSON.stringify(config) + ');</script>';
}

function setup(options = {}) {
  const requests = [];
  const document = { cookie: "twid=u%3D123", querySelector: s => s === "[data-app-frame]" ? {} : null };
  let followed = !!options.followed;
  async function fetch(url, init) {
    const request = new URL(url, "https://x.com");
    requests.push({ request, init });
    if (request.host === "x.com") {
      assert.equal(init.credentials, "omit");
      return { ok: true, text: async () => options.html ?? shell() };
    }
    assert.equal(request.origin, "https://api.x.com");
    assert.equal(init.credentials, "include");
    assert.equal(init.redirect, "error");
    const respond = (result, status = 200) => ({
      ok: status === 200, status, json: async () => result, headers: { get: () => null },
    });
    if (request.pathname === "/graphql/demo-operation/UserByScreenName") {
      const variables = JSON.parse(request.searchParams.get("variables"));
      const result = { __typename: "User", rest_id: "987", core: {
        screen_name: variables.screenName.toUpperCase(), created_at_ms: "1451606400000",
      }, relationship_counts: { followers: 345678 }, profile_bio: { description: "demo" },
        relationship_perspectives: { following: followed, blocking: false },
        ...options.user };
      const data = { user_result_by_screen_name: { result } };
      if (options.onRead) options.onRead(document);
      return respond({ data, errors: options.errors }, options.status);
    }
    assert.equal(init.method, "POST");
    if (request.pathname === "/1.1/friendships/create.json") {
      assert.equal(init.body.get("user_id"), "987");
      followed = !options.pending;
      return respond({ id_str: "987", follow_request_sent: !!options.pending });
    }
    assert.equal(request.pathname, "/1.1/friendships/update.json");
    assert.deepEqual(Object.fromEntries(init.body), { id: "987", device: "true" });
    return respond({ relationship: { source: { notifications_enabled: !options.failNotify }, target: { id_str: "987" } } });
  }
  const api = load("src/x-api.js", ["ttGql", "ttOwnId", "ttRestPost"], { document, ...helpers, fetch, URLSearchParams });
  const { ttFollowAndNotifyUser } = load("src/follow.js", ["ttFollowAndNotifyUser"], { ...api, ...helpers });
  return { requests, read: handle => api.ttGql("UserByScreenName", { screen_name: handle }, false),
    follow: opts => ttFollowAndNotifyUser("demo", "987", opts),
    writes: () => requests.filter(r => r.init.method === "POST").length };
}

test("profile bootstrap uses only the declared operation, host and boolean providers", () => {
  for (const bad of [{ graphqlUrl: "https://example.com/graphql" }, { opId: "../bad-path" },
    { opName: "Wrong" }, { staticVars: null }, { bearer: "" }]) {
    assert.equal(helpers.ttProfileConfig(shell(bad)), null);
  }
  assert.equal(helpers.ttProfileConfig("<script>not JSON</script>"), null);
});

test("modern X shares one profile bootstrap, uses fresh viewer variables and maps Relay fields", async () => {
  const env = setup();
  const [first] = await Promise.all([env.read("Demo"), env.read("Other")]);
  assert.equal(env.requests.length, 3);
  for (const [i, screenName] of ["Demo", "Other"].entries()) {
    const { request, init } = env.requests[i + 1];
    assert.equal(init.cache, "no-store");
    assert.deepEqual(JSON.parse(request.searchParams.get("variables")), {
      screenName, withIdentity: false, [loggedIn]: true, __relay_internal__pv__other: false,
    });
  }
  const author = helpers.ttParseUser(first.data.user.result);
  assert.equal(author.createdAt, "2016-01-01T00:00:00.000Z");
  assert.equal(author.bio, "demo");
  assert.equal(author.followers, 345678);
  assert.equal(author.followed, false);
});

test("new X follow verifies a fresh read before sending notification update with id", async () => {
  const env = setup();
  assert.equal((await env.follow()).status, "done");
  assert.deepEqual(env.requests.map(r => r.request.pathname.split("/").pop()),
    ["demo", "UserByScreenName", "create.json", "UserByScreenName", "update.json"]);
});

test("mismatched viewer, wrong author, absent relationship or partial data cannot authorize writes", async () => {
  for (const options of [{ onRead: doc => { doc.cookie = "twid=u%3D456"; } },
    { user: { rest_id: "888" } }, { user: { core: { screen_name: "other" } } },
    { user: { relationship_perspectives: null } }, { user: { is_following: true } },
    { errors: [{ message: "partial" }] }, { html: "<html></html>" }]) {
    const env = setup(options);
    await assert.rejects(env.follow());
    assert.equal(env.writes(), 0);
  }
});

test("pending accounts, retry-only clicks and already-followed users cannot repeat a follow", async () => {
  const pending = setup({ pending: true });
  assert.equal((await pending.follow()).status, "requested");
  assert.equal(pending.writes(), 1);
  const changed = setup();
  assert.equal((await changed.follow({ checkOnly: true })).status, "notFollowing");
  assert.equal(changed.writes(), 0);
  const retry = setup({ followed: true, failNotify: true });
  assert.equal((await retry.follow({ checkOnly: true })).status, "notifyFailed");
  assert.equal(retry.writes(), 1);
});

test("rate limits propagate without replaying reads or falling through to the old transport", async () => {
  const env = setup({ status: 429 });
  await assert.rejects(env.read("demo"), error => error.status === 429);
  assert.equal(env.requests.length, 2);
});
