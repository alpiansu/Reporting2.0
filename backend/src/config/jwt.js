import jwt from "jsonwebtoken";
import dotenv from "dotenv";

dotenv.config();

const JWT_SECRET = process.env.JWT_SECRET;
const JWT_EXPIRES_IN = process.env.JWT_EXPIRES_IN || "1d";
const JWT_REFRESH_EXPIRES_IN = "7d";

/**
 * Generate a JWT token for a user
 * @param {Object} user - User object containing id and other user data
 * @returns {String} JWT token
 */
const generateToken = user => {
  return jwt.sign(
    {
      id: user.id,
      username: user.username,
      fullName: user.fullName || user.username,
      role: user.role,
      tokenType: "access",
    },
    JWT_SECRET,
    { expiresIn: JWT_EXPIRES_IN },
  );
};

const generateRefreshToken = user => {
  return jwt.sign(
    {
      id: user.id,
      tokenType: "refresh",
    },
    JWT_SECRET,
    { expiresIn: JWT_REFRESH_EXPIRES_IN },
  );
};

/**
 * Verify a JWT token
 * @param {String} token - JWT token to verify
 * @returns {Object} Decoded token payload or null if invalid
 */
const verifyToken = token => {
  try {
    const decoded = jwt.verify(token, JWT_SECRET);
    return decoded.tokenType === "refresh" ? null : decoded;
  } catch (error) {
    return null;
  }
};

const verifyRefreshToken = token => {
  try {
    const decoded = jwt.verify(token, JWT_SECRET);
    return decoded.tokenType === "refresh" ? decoded : null;
  } catch (error) {
    return null;
  }
};

export default {
  generateToken,
  generateRefreshToken,
  verifyToken,
  verifyRefreshToken,
  JWT_SECRET,
  JWT_EXPIRES_IN,
};
