import { describe, expect, it } from "vitest";
import { matchTasks, parseIntent } from "../worker/chat-intents";

describe("parseIntent", () => {
  it("reads check-ins", () => {
    expect(parseIntent("I'm behind")).toEqual({ kind: "checkin", status: "behind" });
    expect(parseIntent("im a bit behind.")).toEqual({ kind: "checkin", status: "behind" });
    expect(parseIntent("All good")).toEqual({ kind: "checkin", status: "on_track" });
    expect(parseIntent("I finished early")).toEqual({ kind: "checkin", status: "done_early" });
  });
  it("reads 'nothing started', but not when it is about one task", () => {
    for (const s of ["I haven't started anything yet", "I'm behind, I haven't started anything yet", "havent started yet"]) {
      expect(parseIntent(s), s).toEqual({ kind: "checkin", status: "behind", notStarted: true });
    }
    expect(parseIntent("I haven't started the lab report")).toBeNull();
  });
  it("reads finished tasks", () => {
    expect(parseIntent("I finished the physics report")).toEqual({ kind: "finished", what: "physics report" });
    expect(parseIntent("done with emails")).toEqual({ kind: "finished", what: "emails" });
    expect(parseIntent("done")).toBeNull();
  });
  it("reads focus, summary and plan commands", () => {
    expect(parseIntent("start focus")).toEqual({ kind: "start_focus" });
    expect(parseIntent("Open the focus room")).toEqual({ kind: "start_focus" });
    expect(parseIntent("How did I do?")).toEqual({ kind: "summary" });
    expect(parseIntent("show my plan")).toEqual({ kind: "show_plan" });
  });
  it("reads profile changes only with an explicit verb and valid value", () => {
    expect(parseIntent("set my daily goal to 3 hours")).toEqual({ kind: "set_goal", minutes: 180 });
    expect(parseIntent("change focus goal to 90 min")).toEqual({ kind: "set_goal", minutes: 90 });
    expect(parseIntent("set max nudges to 2")).toEqual({ kind: "set_nudges", max: 2 });
    expect(parseIntent("set max nudges to 50")).toBeNull();
    expect(parseIntent("turn off nudges")).toEqual({ kind: "set_nudges", max: 0 });
    expect(parseIntent("change my tone to direct")).toEqual({ kind: "set_tone", tone: "direct" });
    expect(parseIntent("set my work hours to 8am - 4pm")).toEqual({ kind: "set_hours", workStart: "08:00", workEnd: "16:00" });
    expect(parseIntent("set my work hours to 18:00 - 6:00")).toBeNull();
    expect(parseIntent("switch to auto mode")).toEqual({ kind: "set_autonomy", autonomy: "auto" });
    expect(parseIntent("ask me first")).toEqual({ kind: "set_autonomy", autonomy: "ask_first" });
    expect(parseIntent("call me Sara")).toEqual({ kind: "set_name", name: "Sara" });
  });
  it("reads recurring commitments", () => {
    expect(parseIntent("add gym every monday and wednesday 17:00 to 18:30")).toEqual({
      kind: "commitment", title: "gym", daysOfWeek: [1, 3], startTime: "17:00", endTime: "18:30",
    });
    expect(parseIntent("add class every weekday 9am - 10am")).toMatchObject({ kind: "commitment", daysOfWeek: [1, 2, 3, 4, 5], startTime: "09:00", endTime: "10:00" });
    expect(parseIntent("add gym every monday")).toEqual({ kind: "commitment_unclear" });
  });
  it("leaves normal day descriptions and crisis text alone", () => {
    expect(parseIntent("I need to finish the report by 5, then call mom and go to the gym, and I'm behind on emails")).toBeNull();
    expect(parseIntent("tomorrow I have a class at 9")).toBeNull();
    expect(parseIntent("I want to kill myself")).toBeNull();
  });
});

describe("matchTasks", () => {
  const open = [{ title: "Physics report" }, { title: "Email Sam" }, { title: "Physics quiz prep" }];
  it("needs every word", () => {
    expect(matchTasks(open, "physics report")).toHaveLength(1);
    expect(matchTasks(open, "physics")).toHaveLength(2);
    expect(matchTasks(open, "gym")).toHaveLength(0);
  });
});
