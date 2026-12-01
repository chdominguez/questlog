import { expect, test } from "@playwright/test";

// A board challenge on the built server, the only place the prod CSP applies: draw, grade with the stub grader, reopen the board.
const USER = { name: "Bo", email: "bo@e2e.test", password: "correct-horse-4" };

test("draw on a board challenge, grade it and reopen the board in Answers", async ({ page, request }) => {
  const csp: string[] = [], offsite: string[] = [];
  page.on("console", (m) => { if (/Content Security Policy/.test(m.text())) csp.push(m.text()); });
  page.on("request", (r) => { if (!r.url().startsWith("http://127.0.0.1")) offsite.push(r.url()); });

  await page.goto("/#/signup");
  await page.getByLabel("Name").fill(USER.name);
  await page.getByLabel("Email").fill(USER.email);
  await page.getByLabel("Password", { exact: true }).fill(USER.password);
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page).toHaveURL(/#\/verify/);
  const mail = await (await request.get(`/__e2e/mail?to=${encodeURIComponent(USER.email)}`)).json();
  await page.goto(/https?:\/\/\S+/.exec(mail.text)![0]);
  await page.getByLabel("Topic").fill("Lists in TypeScript");
  await page.getByRole("button", { name: /Build course/ }).click();
  await expect(page.getByRole("heading", { name: "Course ready" })).toBeVisible({ timeout: 30_000 });
  const start = page.getByRole("link", { name: "Start" });
  const course = await start.getAttribute("href");

  await page.goto("/#/plans"); // credits for the grade
  await page.getByRole("button", { name: "Subscribe" }).click();
  await page.getByRole("button", { name: "Pay" }).click();
  await expect(page.getByRole("heading", { name: "Subscribed" })).toBeVisible({ timeout: 20_000 });

  await page.goto(`/${course}`);
  await page.getByText("Unlock all").click();
  await page.getByRole("link", { name: /Boss/ }).click();
  await page.getByRole("button", { name: /^Challenge\b/ }).click();
  await page.getByRole("button", { name: "Challenge 3" }).click();

  const canvas = page.locator(".excalidraw canvas.interactive");
  await expect(canvas).toBeVisible({ timeout: 20_000 });
  await canvas.scrollIntoViewIfNeeded();
  const box = (await canvas.boundingBox())!;
  await page.mouse.click(box.x + 40, box.y + box.height - 60); // focus the board for its shortcuts
  await page.keyboard.press("r");
  await page.mouse.move(box.x + 300, box.y + 120); // right of the style panel a picked tool opens
  await page.mouse.down();
  await page.mouse.move(box.x + 460, box.y + 220, { steps: 5 });
  await page.mouse.up();
  await page.keyboard.press("t");
  await page.mouse.click(box.x + 540, box.y + 160);
  await page.keyboard.type("API");
  await page.keyboard.press("Escape");

  // Notes, and a clarifying question whose answer shows.
  const notes = page.getByRole("textbox", { name: "Your answer" });
  await notes.fill("Functional: share a list with a team");
  await page.getByRole("textbox", { name: "Question" }).fill("How many users?");
  await page.getByRole("button", { name: /Ask 1/ }).click();
  const reply = page.getByText("Assume 2,000 teams and 50 writes a second at peak.");
  await expect(reply).toBeVisible();

  // The answer in progress survives a reload, paid answer included, and is what gets graded.
  const drafts = () => page.evaluate(() => Object.keys(localStorage).filter((k) => /^ql\.(board|notes)\./.test(k)));
  const notesDraft = () => page.evaluate(() => Object.entries(localStorage).find(([k]) => k.startsWith("ql.notes."))?.[1] ?? "");
  await expect.poll(drafts).toHaveLength(2);
  await expect.poll(notesDraft).toContain("Assume 2,000 teams");
  await page.reload();
  await expect(canvas).toBeVisible({ timeout: 20_000 });
  await expect(notes).toHaveValue("Functional: share a list with a team");
  await expect(reply).toBeVisible();
  const graded = page.waitForRequest((r) => r.url().endsWith("/api/grade"));
  const saved = page.waitForRequest((r) => r.url().endsWith("/api/answers") && r.method() === "POST");
  await page.getByRole("button", { name: /Grade 7/ }).click();
  const clarification = "Clarifications:\nQ: How many users?\nA: Assume 2,000 teams and 50 writes a second at peak.";
  expect((await graded).postDataJSON().answer).toContain(clarification);
  expect((await saved).postDataJSON().answer).toContain(clarification);
  await expect(page.getByText("Board: API")).toBeVisible({ timeout: 20_000 });
  await expect(page.getByRole("img", { name: /out of 10/ })).toBeVisible();
  await expect(page.getByRole("button", { name: /Stronger answer/ })).toHaveCount(0);
  await expect.poll(drafts).toEqual([]); // saved with the answer: the next attempt starts blank
  await page.reload();
  await expect(canvas).toBeVisible({ timeout: 20_000 });
  await expect(notes).toHaveValue("Functional:\nNon-functional:\nScale:\nOut of scope:\nAPI:\n");
  await expect(page.locator(".wa-qa")).toHaveCount(0); // the reply's text now shows only under Previous attempts

  await page.goto(`/${course}/answers`);
  await page.getByText("Design a shared to-do list service.").click();
  await page.locator(".ans-try summary").first().click();
  await page.getByRole("button", { name: "Show board" }).click();
  await expect(page.locator(".ans-try .excalidraw canvas").first()).toBeVisible({ timeout: 20_000 });

  expect(csp).toEqual([]);
  expect(offsite).toEqual([]);
});
