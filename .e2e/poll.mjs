/** Await each asynchronous probe before deciding whether a condition is true. */
export async function pollPage(page, predicate, arg, { timeout = 25000 } = {}) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const value = await page.evaluate(predicate, arg);
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`Timed out waiting for page condition: ${predicate.toString().slice(0, 180)}`);
}
