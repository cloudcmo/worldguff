const jwt = require("jsonwebtoken");
const SECRET = process.env.JWT_SECRET;

function signToken(payload) {
  return jwt.sign(payload, SECRET, { expiresIn: "30d" });
}

function verifyToken(authHeader) {
  if (!authHeader || !authHeader.startsWith("Bearer ")) return null;
  try {
    return jwt.verify(authHeader.slice(7), SECRET);
  } catch {
    return null;
  }
}

module.exports = { signToken, verifyToken };
