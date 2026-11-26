import mongoose from "mongoose";

let isConnected = false;

const connectDB = async () => {
  if (isConnected) {
    return;
  }

  try {
    const maxPoolSize = parseInt(process.env.MONGO_MAX_POOL_SIZE, 10) || 25;
    const minPoolSize = parseInt(process.env.MONGO_MIN_POOL_SIZE, 10) || 2;

    // Sized for Render Free tier (512MB RAM) while supporting 100-150 concurrent student requests
    await mongoose.connect(process.env.MONGO_URI, {
      maxPoolSize,
      minPoolSize,
      maxIdleTimeMS: 30000,
      serverSelectionTimeoutMS: 5000,
      socketTimeoutMS: 30000,
    });
    isConnected = true;
    console.log(`✅ MongoDB connected (Production Pool Optimized: min ${minPoolSize}, max ${maxPoolSize})`);
  } catch (err) {
    console.error("❌ MongoDB connection failed:", err.message);
    process.exit(1);
  }
};

export const disconnectDB = async () => {
  if (isConnected) {
    try {
      await mongoose.connection.close(false);
      isConnected = false;
      console.log("MongoDB connection closed cleanly.");
    } catch (err) {
      console.error("Error closing MongoDB connection:", err.message);
    }
  }
};

export default connectDB;
