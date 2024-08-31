# Define a build argument for the base image with a default value
ARG BASE_IMAGE=mcr.microsoft.com/vscode/devcontainers/typescript-node:0-18

# Use the argument as the base image
FROM ${BASE_IMAGE}

# Copy package files to the container
ADD package.json package-lock.json /tmp/

# Set the working directory inside the container
WORKDIR /tmp/

# Install the dependencies
RUN npm install