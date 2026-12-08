import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { bakeRefs } from "../scripts/refs.mjs";

describe("bakeRefs", () => {
  it("highlights JS and shell <pre> blocks and is byte-for-byte idempotent", () => {
    const input = `<!doctype html>
<html><body>
  <main>
    <section id="s1">
      <p>Use <code>MessagePort</code> and a SharedWorker &mdash; once per section.</p>
      <p>A second MessagePort in the same section is not re-linked.</p>
      <pre><span class="c">// check limit</span>
if (a &lt; b &amp;&amp; c <= 10) port.postMessage("ok");</pre>
      <pre data-command>curl -fsSLO https://port-authority.dev/bridge.mjs</pre>
      <pre data-no-hl>leave raw &lt;code&gt;</pre>
    </section>
    <section id="s2">
      <p>In section two, MessagePort links again. Comlink links once per page.</p>
      <p>Second mention of Comlink does not link.</p>
    </section>
    <section id="s3">
      <p>Comlink in section three still does not link again.</p>
    </section>
  </main>
</body></html>`;

    const once = bakeRefs(input, "/patterns/hello/");
    const twice = bakeRefs(once, "/patterns/hello/");
    assert.equal(twice, once, "second pass must be byte-identical");

    // Highlighted JS block
    assert.match(once, /<pre class="hl" tabindex="0"><code><span class="hl-c">\/\/ check limit<\/span>/);
    assert.match(once, /<span class="hl-k">if<\/span> \(a &lt; b &amp;&amp; c &lt;= <span class="hl-n">10<\/span>\)[\s\S]*<\/code><\/pre>/);
    // Highlighted shell block
    assert.match(once, /<pre class="hl" data-command tabindex="0"><code><span class="hl-k">curl<\/span>[\s\S]*<\/code><\/pre>/);
    // Re-running bakeRefs on pre-baked <pre class="hl" tabindex="0"><code>...</code></pre> stays identical
    assert.equal(bakeRefs('<!doctype html><html><body><main><pre class="hl" tabindex="0"><code><span class="hl-k">let</span> x;</code></pre></main></body></html>', "/"), '<!doctype html><html><body><main><pre class="hl" tabindex="0"><code><span class="hl-k">let</span> x;</code></pre></main></body></html>');
    // Skipped data-no-hl block
    assert.match(once, /<pre data-no-hl>leave raw &lt;code&gt;<\/pre>/);
    // Entity preservation
    assert.ok(once.includes("&mdash;"), "HTML entity &mdash; must be preserved verbatim");
    // Inline <code> wrapped in a.ref
    assert.match(once, /<a class="ref" href="https:\/\/developer\.mozilla\.org\/en-US\/docs\/Web\/API\/MessagePort"[^>]*><code>MessagePort<\/code><\/a>/);
    // Second MessagePort in s1 NOT linked, first in s2 IS linked
    const mpLinks = once.match(/<a class="ref" href="https:\/\/developer\.mozilla\.org\/en-US\/docs\/Web\/API\/MessagePort"/g) || [];
    assert.equal(mpLinks.length, 2, "MessagePort linked once in s1 and once in s2");
    // Project Comlink linked once across entire page
    const comlinkLinks = once.match(/<a class="ref" href="https:\/\/github\.com\/GoogleChromeLabs\/comlink"/g) || [];
    assert.equal(comlinkLinks.length, 1, "project Comlink linked once per page");
    // References footer appended inside <main>
    assert.match(once, /<section class="refs" aria-labelledby="refs-title">[\s\S]*<dt>MessagePort<\/dt>[\s\S]*Comlink<\/a>, by Surma[\s\S]*<\/section>\s*<\/main>/);
  });

  it("credits pre-existing links and skips headings, svg, script, style, and .demo", () => {
    const input = `<!doctype html>
<html><body>
  <main>
    <section>
      <h2>MessagePort in heading</h2>
      <p>Already linked: <a href="https://developer.mozilla.org/en-US/docs/Web/API/MessagePort">MessagePort</a>, so MessagePort here stays plain.</p>
      <div class="demo"><p>MessageChannel inside demo</p><pre>const x = 1;</pre></div>
      <svg><text>MessageChannel in svg</text></svg>
      <p hidden>MessageChannel hidden</p>
    </section>
  </main>
  <script>const s = "MessageChannel";</script>
</body></html>`;

    const out = bakeRefs(input, "/");
    assert.equal(bakeRefs(out, "/"), out);
    assert.ok(!out.includes('<a class="ref"'), "existing link should prevent duplicate .ref link and skipped elements must not be linked");
    assert.ok(out.includes("<dt>MessagePort</dt>"), "pre-existing link should still add MessagePort to References");
    assert.ok(!out.includes("<dt>MessageChannel</dt>"), "MessageChannel only appeared in skipped areas");
    assert.ok(out.includes('<div class="demo"><p>MessageChannel inside demo</p><pre>const x = 1;</pre></div>'), "pre inside .demo must not be highlighted");
  });

  it("does not add a References section when nothing is mentioned and omits refs-more on /reading/", () => {
    const plain = `<!doctype html><html><body><main><p>Hello world.</p></main></body></html>`;
    assert.equal(bakeRefs(plain, "/"), plain);

    const reading = `<!doctype html><html><body><main><p>A MessagePort.</p></main></body></html>`;
    const out = bakeRefs(reading, "/reading/");
    assert.ok(out.includes('id="refs-title"'));
    assert.ok(!out.includes("refs-more"), "/reading/ must not link to Further reading");
  });

  it("preserves exact indentation when stripping and re-adding the References section", () => {
    const input = `<!doctype html>
<html>
<body>
  <div class="wrap">
    <main id="main">
      <section>
        <p>Talk over a MessagePort.</p>
      </section>
    </main>
    <footer>Done</footer>
  </div>
</body>
</html>`;
    const once = bakeRefs(input, "/patterns/hello/");
    const twice = bakeRefs(once, "/patterns/hello/");
    const thrice = bakeRefs(twice, "/patterns/hello/");
    assert.equal(twice, once);
    assert.equal(thrice, once);
    assert.ok(once.includes('      <section class="refs" aria-labelledby="refs-title">\n'));
    assert.ok(once.includes('      </section>\n    </main>'));
  });
});
