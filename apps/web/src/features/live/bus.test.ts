import { describe, expect, it, vi } from "vitest";
import { isDataChange, liveBus, parseSse } from "./bus";

describe("parseSse", () => {
  it("parses complete frames and keeps the unfinished tail", () => {
    const { frames, rest } = parseSse('retry: 3000\n\nevent: ready\ndata: {"unread":1}\n\n: ping\n\nevent: change\ndata: {"type":"task.updated"}\n\nevent: cha');
    expect(frames).toEqual([
      { event: "ready", data: { unread: 1 } },
      { event: "change", data: { type: "task.updated" } },
    ]);
    expect(rest).toBe("event: cha");
    // The tail completes on the next chunk.
    expect(parseSse(`${rest}nge\ndata: {"type":"comment.added"}\n\n`).frames).toEqual([{ event: "change", data: { type: "comment.added" } }]);
  });

  it("ignores heartbeats and data that isn't JSON", () => {
    expect(parseSse(": ping\n\nevent: change\ndata: <script>\n\n").frames).toEqual([]);
  });
});

describe("liveBus", () => {
  it("delivers hints to listeners until they unsubscribe", () => {
    const fn = vi.fn();
    const off = liveBus.on(fn);
    liveBus.emit({ type: "notification", unread: 2 });
    off();
    liveBus.emit({ type: "notification", unread: 3 });
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it("knows which hints mean page data changed", () => {
    expect(isDataChange({ type: "task.updated" })).toBe(true);
    expect(isDataChange({ type: "comment.added" })).toBe(true);
    expect(isDataChange({ type: "notification" })).toBe(false);
    expect(isDataChange({ type: "agent.run" })).toBe(false);
  });
});
