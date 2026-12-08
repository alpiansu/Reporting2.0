import fs from "fs/promises";
import os from "os";
import path from "path";
import userService from "../modules/user/user.service.js";

jest.mock("../config/logger.js", () => ({
  __esModule: true,
  default: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

describe("UserService JSON persistence", () => {
  let tempDir;
  let originalState;

  beforeEach(async () => {
    originalState = {
      filePath: userService.filePath,
      userList: userService.userList,
      initialized: userService.initialized,
      lastAccessTime: userService.lastAccessTime,
    };
    if (userService.cacheTimer) clearTimeout(userService.cacheTimer);
    userService.cacheTimer = null;
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "reporting-users-"));
    userService.filePath = path.join(tempDir, "users.json");
    userService.userList = [];
    userService.initialized = false;
    userService.lastAccessTime = 0;
  });

  afterEach(async () => {
    if (userService.cacheTimer) clearTimeout(userService.cacheTimer);
    userService.cacheTimer = null;
    userService.filePath = originalState.filePath;
    userService.userList = originalState.userList;
    userService.initialized = originalState.initialized;
    userService.lastAccessTime = originalState.lastAccessTime;
    await fs.rm(tempDir, { recursive: true, force: true });
  });

  test("does not replace a corrupt user file with a default account", async () => {
    const corruptData = "{broken";
    await fs.writeFile(userService.filePath, corruptData);

    await expect(userService.initialize()).rejects.toThrow(SyntaxError);
    await expect(fs.readFile(userService.filePath, "utf8")).resolves.toBe(corruptData);
  });

  test("serializes concurrent creates and preserves unique IDs", async () => {
    await fs.writeFile(userService.filePath, "[]");

    const users = await Promise.all([
      userService.createUser({ username: "first", email: "first@example.test", password: "pass-one" }),
      userService.createUser({ username: "second", email: "second@example.test", password: "pass-two" }),
    ]);

    expect(users.map(user => user.id).sort()).toEqual([1, 2]);
    const savedUsers = JSON.parse(await fs.readFile(userService.filePath, "utf8"));
    expect(savedUsers.map(user => user.username).sort()).toEqual(["first", "second"]);
  });

  test("rejects concurrent creates with the same username", async () => {
    await fs.writeFile(userService.filePath, "[]");
    const create = () =>
      userService.createUser({ username: "same", email: "same@example.test", password: "pass-word" });

    const results = await Promise.allSettled([create(), create()]);

    expect(results.filter(result => result.status === "fulfilled")).toHaveLength(1);
    expect(results.filter(result => result.status === "rejected")).toHaveLength(1);
  });
});
