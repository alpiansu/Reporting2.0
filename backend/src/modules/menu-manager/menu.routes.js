/**
 * Menu Routes
 * Defines API endpoints for menu management
 */
import express from 'express';
import { getAllMenus,
  getMenuById,
  getMenusByRole,
  getMenusForCurrentUser,
  createMenu,
  updateMenu,
  deleteMenu,
  createCategory,
  updateCategory,
  deleteCategory,
  addMenuItem,
  updateMenuItem,
  deleteMenuItem,
  moveMenuItem } from './menu.controller.js';
import { authenticateJWT, authorizeRole } from '../../middlewares/index.js';

const router = express.Router();

router.use(authenticateJWT);

router.get("/", getAllMenus);
router.get("/:id", getMenuById);
router.get("/role/:role", getMenusByRole);
router.get("/user/current", getMenusForCurrentUser);

router.use(authorizeRole(["admin", "superadmin"]));

router.post("/", createMenu);
router.put("/:id", updateMenu);
router.delete("/:id", deleteMenu);

// ===== CATEGORY ROUTES =====
router.post("/categories", createCategory);
router.put("/categories/:id", updateCategory);
router.delete("/categories/:id", deleteCategory);

// ===== MENU ITEM ROUTES =====
router.post("/categories/:categoryId/items", addMenuItem);
router.put("/categories/:categoryId/items/:itemId", updateMenuItem);
router.delete("/categories/:categoryId/items/:itemId", deleteMenuItem);
router.post("/categories/:fromCategoryId/items/:itemId/move/:toCategoryId", moveMenuItem);

export default router;
