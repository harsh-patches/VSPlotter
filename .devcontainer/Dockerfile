FROM node:latest

# Essential tools
RUN apt-get install git bash

# VSCode libraries
RUN npm install -g yo generator-code

# Third-party dependencies
RUN npm install -g uplot

# Install Node test dependencies
RUN apt-get update
RUN apt-get install -y libnss3 libnspr4 libatk1.0-0 libatk-bridge2.0-0 libcups2 \
                       libdrm2 libxkbcommon0 libxcomposite1 libxdamage1 libxfixes3 \
                       libxrandr2 libgbm1 libasound2 libgtk-3-0 libx11-xcb1 \
                       libxcb-dri3-0 libxss1 libgconf-2-4 libasound2 libxtst6 xvfb

USER node

ENTRYPOINT /bin/bash

WORKDIR /home/node