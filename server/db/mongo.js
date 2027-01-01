import mongoose from 'mongoose';
import { config } from '../config.js';

let connected = false;
let lastError = null;

export async function connectMongo() {
  if (!config.mongo.uri) {
    lastError = 'MONGODB_URI is not configured.';
    console.warn(`[mongo] ${lastError}`);
    return { ok: false, error: lastError };
  }

  if (mongoose.connection.readyState === 1) {
    connected = true;
    return { ok: true };
  }

  try {
    await mongoose.connect(config.mongo.uri, {
      dbName: config.mongo.dbName,
      serverSelectionTimeoutMS: 8000,
    });
    connected = true;
    lastError = null;
    console.log(`✅ MongoDB connected (db: ${config.mongo.dbName}).`);
    return { ok: true };
  } catch (err) {
    connected = false;
    lastError = err.message;
    console.warn(`⚠️ MongoDB unavailable (${err.message}). Auth, cart, and orders require MongoDB.`);
    return { ok: false, error: lastError };
  }
}

export function isMongoConnected() {
  return mongoose.connection.readyState === 1 || connected;
}

export function getMongoStatus() {
  return {
    connected: mongoose.connection.readyState === 1,
    dbName: config.mongo.dbName,
    lastError,
  };
}

export function requireMongo(req, res, next) {
  if (mongoose.connection.readyState !== 1) {
    return res.status(503).json({
      error: 'Customer database (MongoDB) is currently unavailable. Please verify MONGODB_URI and network connectivity.',
    });
  }
  next();
}
