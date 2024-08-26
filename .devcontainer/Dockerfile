FROM node:latest

# Essential tools
RUN apt-get install git bash

# VSCode libraries
RUN npm install -g yo generator-code

# Third-party dependencies
RUN npm install -g uplot

USER node

ENTRYPOINT /bin/bash

WORKDIR /home/node