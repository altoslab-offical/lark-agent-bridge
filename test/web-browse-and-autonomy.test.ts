import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { detectAiSlop, detectBossBuckPassing } from "../src/roles/anti-ai-lint.js";
import { isRoleAutoWebBrowseEnabled, ROLE_KEYS } from "../src/roles/registry.js";
import {
  extractUrlsFromText,
  needsAutonomousWebSearch,
  validatePublicUrl,
} from "../src/roles/tools/web-browse.js";
import { normalizeCleanUrl } from "../src/roles/tools/x-trends.js";

describe("Autonomous Web Browse & SSRF Security", () => {
  it("blocks localhost, private IPv4/IPv6, metadata IPs, and non-http protocols", async () => {
    const blockedUrls = [
      "http://127.0.0.1:8080/secret",
      "http://localhost/admin",
      "http://169.254.169.254/latest/meta-data/",
      "http://10.0.0.1/internal",
      "http://192.168.1.10/router",
      "http://[::1]/",
      "file:///etc/passwd",
      "javascript:alert(1)",
    ];
    for (const u of blockedUrls) {
      await assert.rejects(() => validatePublicUrl(u), `Must block ${u}`);
    }
  });

  it("extracts up to 3 clean URLs and triggers live search only when real-world lookup is needed", () => {
    const urls = extractUrlsFromText(
      "帮我看 https://example.com/a，还有 https://example.org/b?x=1 和 https://example.net/c 以及 https://example.com/d",
    );
    assert.equal(urls.length, 3);
    assert.equal(urls[0], "https://example.com/a");
    assert.equal(urls[1], "https://example.org/b?x=1");
    assert.equal(urls[2], "https://example.net/c");

    assert.equal(needsAutonomousWebSearch("帮我查一下今天美元兑人民币汇率"), true);
    assert.equal(needsAutonomousWebSearch("核实一下 OpenAI 最新定价政策"), true);
    assert.equal(needsAutonomousWebSearch("把这句话改短一点"), false);
  });

  it("enables autoWebBrowse by default on all registered roles", () => {
    for (const key of ROLE_KEYS) {
      assert.equal(isRoleAutoWebBrowseEnabled(key), true, `${key} should have autoWebBrowse`);
    }
  });
});

describe("Zero Buck-Passing Guard", () => {
  it("flags lazy phrases that push work back onto the boss, while allowing honest login-wall reports", () => {
    for (const bad of [
      "这个请老板自己去查一下官网",
      "我无法打开网页，麻烦您帮我搜一下",
      "您可以打开官网看看最新定价",
      "请您先整理好内容发我",
    ]) {
      assert.equal(detectBossBuckPassing(bad).violates, true, `Should catch: ${bad}`);
    }

    const honestBlocked =
      "老板，我尝试打开了该页面，但遇到登录墙拦截没法直接读原文；麻烦您截图或转发正文，我立刻接着办。";
    assert.equal(detectBossBuckPassing(honestBlocked).violates, false);

    // Tracking params stripped & QA quoted anti-examples ignored
    assert.equal(
      normalizeCleanUrl("https://www.court.gov.cn/fabu/xiangqing/419382.html?utm_source=openai"),
      "https://www.court.gov.cn/fabu/xiangqing/419382.html",
    );
    assert.equal(
      detectAiSlop("文案问题：“这不是效率问题，而是底层逻辑”太虚了。", { ignoreQuoted: true }).score,
      0,
    );
  });
});
