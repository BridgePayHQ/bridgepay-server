module.exports = {
  apps: [
    {
      name: process.env.PM2_NAME || "api",
      script: "dist/src/main.js",
      max_memory_restart: "500M",
      env: {
        NODE_ENV: process.env.NODE_ENV || "production",
      },
    },
  ],
};
