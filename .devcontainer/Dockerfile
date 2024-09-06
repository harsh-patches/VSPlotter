# Define a build argument for the base image with a default value
ARG BASE_IMAGE=mcr.microsoft.com/vscode/devcontainers/typescript-node:0-18

# Use the argument as the base image
FROM ${BASE_IMAGE}

# Install additional required libraries
RUN apt-get update && apt-get install -y \
    libnss3 \
    libnspr4 \
    libatk1.0-0 \
    libatk-bridge2.0-0 \
    libcups2 \
    libdrm2 \
    libxkbcommon0 \
    libxcomposite1 \
    libxdamage1 \
    libxfixes3 \
    libxrandr2 \
    libgbm1 \
    libasound2 \
    libgtk-3-0 \
    libx11-xcb1 \
    libxcb-dri3-0 \
    libxss1 \
    libgconf-2-4 \
    libnss3-dev \
    libxss1 \
    xvfb \
    dbus \
    dbus-x11 \
    && apt-get clean \
    && rm -rf /var/lib/apt/lists/*

# Copy package files to the container
ADD package.json package-lock.json /tmp/

# Set the working directory inside the container
WORKDIR /tmp/

# Install the dependencies
RUN npm install