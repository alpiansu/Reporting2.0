import express from "express";
import fs from "fs/promises";
import os from "os";
import path from "path";
import request from "supertest";
import jwt from "../config/jwt.js";
import userService from "../modules/user/user.service.js";
import authRoutes from "../modules/auth/auth.routes.js";

jest.mock("../config/logger.js", () => ({
  __esModule: true,
  default: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

jest.mock("../middlewares/multerProfileImage.js", () => ({
  __esModule: true,
  default: { single: () => (_req, _res, next) => next() },
}));

describe("refresh token flow", () => {
  let tempDir;
  let originalState;
  const app = express();

  beforeAll(() => {
    app.use(express.json(), authRoutes);
  });

  beforeEach(async () => {
    originalState = {
      filePath: userService.filePath,
      userList: userService.userList,
      initialized: userService.initialized,
      lastAccessTime: userService.lastAccessTime,
    };
    if (userService.cacheTimer) clearTimeout(userService.cacheTimer);
    userService.cacheTimer = null;
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "reporting-refresh-"));
    userService.filePath = path.join(tempDir, "users.json");
    userService.userList = [];
    userService.initialized = false;
    userService.lastAccessTime = 0;
    await fs.writeFile(
      userService.filePath,
      JSON.stringify([
        {
          id: 42,
          username: "active",
          fullName: "Active User",
          role: "admin",
          isActive: true,
          password: "not-used",
        },
      ]),
    );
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

  test("refreshes without an access token and keeps refresh tokens off protected routes", async () => {
    const refreshToken = jwt.generateRefreshToken({ id: 42 });
    const response = await request(app)
      .post("/refresh-token")
      .send({ refreshToken })
      .expect(200);

    expect(jwt.verifyToken(response.body.token)).toMatchObject({
      id: 42,
      role: "admin",
      tokenType: "access",
    });
    await request(app)
      .get("/profile")
      .set("Authorization", `Bearer ${refreshToken}`)
      .expect(401);
  });

  test("rejects refresh tokens for inactive accounts", async () => {
    const users = JSON.parse(await fs.readFile(userService.filePath, "utf8"));
    users[0].isActive = false;
    await fs.writeFile(userService.filePath, JSON.stringify(users));

    await request(app)
      .post("/refresh-token")
      .send({ refreshToken: jwt.generateRefreshToken({ id: 42 }) })
      .expect(401);
  });
});
