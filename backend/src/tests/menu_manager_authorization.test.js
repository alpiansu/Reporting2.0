import express from "express";
import request from "supertest";
import jwt from "../config/jwt.js";
import menuRoutes from "../modules/menu-manager/menu.routes.js";

jest.mock("../config/logger.js", () => ({
  __esModule: true,
  default: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

jest.mock("../modules/menu-manager/menu.controller.js", () => {
  const handler = (_req, res) => res.status(204).end();
  return {
    __esModule: true,
    getAllMenus: handler,
    getMenuById: handler,
    getMenusByRole: handler,
    getMenusForCurrentUser: handler,
    createMenu: handler,
    updateMenu: handler,
    deleteMenu: handler,
    createCategory: handler,
    updateCategory: handler,
    deleteCategory: handler,
    addMenuItem: handler,
    updateMenuItem: handler,
    deleteMenuItem: handler,
    moveMenuItem: handler,
  };
});

const app = express();
app.use(express.json(), menuRoutes);

const tokenFor = role =>
  jwt.generateToken({ id: 1, username: "test", fullName: "Test", role });

describe("menu manager authorization", () => {
  test("blocks normal users from menu changes but leaves reads available", async () => {
    const token = tokenFor("user");

    await request(app)
      .post("/")
      .set("Authorization", `Bearer ${token}`)
      .send({})
      .expect(403);
    await request(app)
      .delete("/1")
      .set("Authorization", `Bearer ${token}`)
      .expect(403);
    await request(app)
      .get("/")
      .set("Authorization", `Bearer ${token}`)
      .expect(204);
  });

  test("allows admin menu changes", async () => {
    await request(app)
      .post("/")
      .set("Authorization", `Bearer ${tokenFor("admin")}`)
      .send({})
      .expect(204);
  });
});
