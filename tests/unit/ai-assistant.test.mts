import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { parseChatInline, parseChatMarkdown, plainText, safeChatHref } from "../../src/lib/ai/chat-markdown.ts";
import {
  createSseParser,
  DEFAULT_MODELS,
  FOLLOWUPS_MARKER,
  parseFollowups,
  parseModelList,
  readChunk,
  shouldFallBack,
  splitFollowups,
  thinkingFor,
} from "../../src/lib/ai/stream.ts";
import { shortName, studentBlock, summarizeMarks, teacherBlock, trendOf, type MarkRow } from "../../src/lib/ai/grade-summary.ts";
import { buildSystemPrompt } from "../../src/lib/ai/prompt.ts";

describe("7AI markdown", () => {
  it("reads headings, tables, code, maths and lists", () => {
    const blocks = parseChatMarkdown(
      "## Ҳал\n\nМатн **муҳим** ва $x^2$.\n\n| A | B |\n|:--|--:|\n| 1 | 2 |\n\n```python\nprint(1)\n```\n\n$$\n\\frac{a}{b}\n$$\n\n1. як\n2. ду\n   - зер\n\n> иқтибос\n\n---",
    );
    assert.deepEqual(blocks.map((b) => b.type), ["heading", "paragraph", "table", "code", "math", "list", "quote", "rule"]);
    const table = blocks[2]!;
    assert.ok(table.type === "table");
    assert.deepEqual(table.align, ["left", "right"]);
    assert.equal(table.rows.length, 1);
    const code = blocks[3]!;
    assert.ok(code.type === "code");
    assert.equal(code.lang, "python");
    assert.equal(code.value, "print(1)");
    assert.equal(code.open, false);
    const math = blocks[4]!;
    assert.ok(math.type === "math");
    assert.equal(math.value, "\\frac{a}{b}");
    const list = blocks[5]!;
    assert.ok(list.type === "list" && list.ordered);
    assert.equal(list.items.length, 2);
    assert.equal(list.items[1]!.sublist?.type, "list");
  });

  it("keeps an unfinished code block together while the answer streams", () => {
    const blocks = parseChatMarkdown("Мисол:\n\n```js\nconst a = 1;\n\nconst b = 2;");
    assert.deepEqual(blocks.map((b) => b.type), ["paragraph", "code"]);
    const code = blocks[1]!;
    assert.ok(code.type === "code" && code.open);
    assert.equal(code.value, "const a = 1;\n\nconst b = 2;");
  });

  it("tells maths from prices and keeps escaped marks", () => {
    const nodes = parseChatInline("Нарх $5 ва $10, аммо $a+b$ ва \\(c\\) ва \\*не\\*");
    assert.deepEqual(
      nodes.filter((n) => n.type === "math").map((n) => (n.type === "math" ? n.value : "")),
      ["a+b", "c"],
    );
    assert.ok(nodes.some((n) => n.type === "text" && n.value.includes("*не*")));
  });

  it("never links to a dangerous scheme", () => {
    for (const href of ["javascript:alert(1)", "data:text/html,x", "//evil.example", " vbscript:x"]) {
      assert.equal(safeChatHref(href), null);
    }
    const nodes = parseChatInline("[бад](javascript:alert(1)) ва [хуб](https://example.com/a)");
    assert.deepEqual(nodes.filter((n) => n.type === "link").map((n) => (n.type === "link" ? n.href : "")), ["https://example.com/a"]);
  });

  it("leaves snake_case alone and reads emphasis", () => {
    const nodes = parseChatInline("my_var_name ва *курсив* ва __ғафс__");
    assert.ok(nodes.some((n) => n.type === "text" && n.value.includes("my_var_name")));
    assert.ok(nodes.some((n) => n.type === "em"));
    assert.ok(nodes.some((n) => n.type === "strong"));
  });

  it("turns an answer back into text", () => {
    assert.equal(plainText(parseChatMarkdown("**Ҷавоб:** $x=2$\n\n- як")), "Ҷавоб: x=2\n\n- як");
  });
});

describe("7AI and Gemini", () => {
  it("falls back only when another model could answer", () => {
    for (const status of [404, 429, 500, 503, 504]) assert.equal(shouldFallBack(status), true, String(status));
    for (const status of [400, 401, 403]) assert.equal(shouldFallBack(status), false, String(status));
  });

  it("reads the model list from the environment", () => {
    assert.deepEqual(parseModelList(undefined), [...DEFAULT_MODELS]);
    assert.deepEqual(parseModelList(" models/gemini-x-pro , gemini-y,gemini-y, bad name!"), ["gemini-x-pro", "gemini-y"]);
    assert.deepEqual(parseModelList(" , "), [...DEFAULT_MODELS]);
  });

  it("splits server-sent events across chunks", () => {
    const parser = createSseParser();
    assert.deepEqual(parser.push('data: {"a":'), []);
    assert.deepEqual(parser.push('1}\r\n\r\ndata: {"b":2}\n\n'), ['{"a":1}', '{"b":2}']);
    assert.deepEqual(parser.push("data: tail"), []);
    assert.deepEqual(parser.flush(), ["tail"]);
  });

  it("skips the model's reasoning and notices refusals", () => {
    const chunk = readChunk({
      candidates: [{ content: { parts: [{ text: "думаю", thought: true }, { text: "Салом" }] }, finishReason: "STOP" }],
    });
    assert.deepEqual(chunk, { text: "Салом", finish: "STOP", blocked: null, calls: [], parts: [] });
    assert.equal(readChunk({ promptFeedback: { blockReason: "SAFETY" } }).blocked, "SAFETY");
    assert.deepEqual(readChunk(null), { text: "", finish: null, blocked: null, calls: [], parts: [] });
  });

  it("keeps a call to a tool as it came, signature and all", () => {
    const part = { functionCall: { name: "search_school", args: { query: "алгебра" } }, thoughtSignature: "sig" };
    const chunk = readChunk({ candidates: [{ content: { parts: [part] } }] });
    assert.deepEqual(chunk.calls, [{ name: "search_school", args: { query: "алгебра" } }]);
    assert.deepEqual(chunk.parts, [part]);
    assert.equal(chunk.text, "");
    const odd = readChunk({ candidates: [{ content: { parts: [{ functionCall: { name: "x", args: [1] } }] } }] });
    assert.deepEqual(odd.calls, [{ name: "x", args: {} }]);
  });

  it("asks each model to think only a little", () => {
    assert.deepEqual(thinkingFor("gemini-3.8-flash"), { thinkingLevel: "low" });
    assert.deepEqual(thinkingFor("gemini-3.5-flash-lite"), { thinkingLevel: "low" });
    assert.deepEqual(thinkingFor("gemini-2.5-flash"), { thinkingBudget: 512 });
    assert.equal(thinkingFor("gemini-2.5-flash-lite"), null);
    assert.equal(thinkingFor("gemini-2.0-flash"), null);
    assert.equal(thinkingFor("something-else"), null);
  });

  it("separates follow-up questions and hides a half-arrived marker", () => {
    const done = splitFollowups(`Ҷавоб.\n\n${FOLLOWUPS_MARKER}\n["Мисоли дигар", "Мисоли дигар", "Машқ деҳ"]`);
    assert.equal(done.body, "Ҷавоб.");
    assert.deepEqual(done.followups, ["Мисоли дигар", "Машқ деҳ"]);
    assert.equal(splitFollowups("Ҷавоб.\n<<<FOLL").body, "Ҷавоб.");
    assert.equal(splitFollowups("a <<< b").body, "a <<< b");
    assert.deepEqual(parseFollowups("not json"), []);
  });
});

describe("7AI and marks", () => {
  const row = (subject: string, score: number, date: string, extra: Partial<MarkRow> = {}): MarkRow => ({
    subject,
    score,
    maxScore: 10,
    weight: 1,
    isFinal: false,
    kind: "Дарс",
    date,
    ...extra,
  });

  it("averages like the grades page and ranks subjects", () => {
    const summary = summarizeMarks([
      row("Алгебра", 9, "2026-10-01"),
      row("Алгебра", 7, "2026-10-02", { weight: 3 }),
      row("Алгебра", 10, "2026-10-03", { isFinal: true, kind: "Чоряки 1" }),
      row("Физика", 5, "2026-10-01"),
      row("Физика", 18, "2026-10-02", { maxScore: 20 }),
      row("Химия", 10, "2026-10-01"),
      row("Таърих", 6, "2026-10-01"),
    ]);
    const algebra = summary.subjects.find((s) => s.subject === "Алгебра")!;
    assert.equal(algebra.average, 7.5);
    assert.equal(algebra.count, 2);
    assert.deepEqual(algebra.finals, [{ kind: "Чоряки 1", mark: 10 }]);
    assert.equal(summary.subjects.find((s) => s.subject === "Физика")!.average, 7);
    assert.deepEqual(summary.strongest, ["Химия", "Алгебра"]);
    assert.deepEqual(summary.weakest, ["Таърих", "Физика"]);
    assert.equal(summary.overall, 7.6);
    assert.match(studentBlock("Али", summary), /\| Алгебра \| 7\.5 \| 2 \|/);
  });

  it("sees a trend only with enough marks", () => {
    assert.equal(trendOf([5, 6, 8]), null);
    assert.equal(trendOf([5, 5, 8, 9]), "up");
    assert.equal(trendOf([9, 9, 6, 6]), "down");
    assert.equal(trendOf([7, 8, 8, 7]), "steady");
  });

  it("says plainly when there are no marks", () => {
    assert.match(studentBlock("Али", summarizeMarks([])), /No marks recorded/);
    assert.match(teacherBlock([]), /No marks recorded/);
  });

  it("summarises a teacher's classes with short names", () => {
    const block = teacherBlock([
      { group: "7А — Алгебра", student: shortName("Али", "Каримов"), score: 4, maxScore: 10, weight: 1, isFinal: false },
      { group: "7А — Алгебра", student: shortName("Зарина", "Саидова"), score: 9, maxScore: 10, weight: 1, isFinal: false },
    ]);
    assert.match(block, /\| 7А — Алгебра \| 6\.5 \| 2 \| 2 \| Али К\. 4 \| Зарина С\. 9 \|/);
  });
});

describe("7AI's instructions", () => {
  it("names 7AI and its maker, keeps data as data and asks for follow-ups", () => {
    const prompt = buildSystemPrompt({
      schoolName: "МТМУ №7",
      schoolFullName: "Муассисаи таълимии миёнаи умумии №7",
      firstName: "Руслан",
      viewer: "student",
      locale: "ru",
      today: "2026-12-11",
      data: "## Руслан\nOverall: 8",
    });
    assert.match(prompt, /You are 7AI/);
    assert.match(prompt, /Nosirzoda Mehrovar/);
    assert.match(prompt, /Never claim to be human/);
    assert.match(prompt, /use Russian/);
    assert.match(prompt, /<DATA>\n## Руслан\nOverall: 8\n<\/DATA>/);
    assert.ok(prompt.includes(FOLLOWUPS_MARKER));
  });
});
