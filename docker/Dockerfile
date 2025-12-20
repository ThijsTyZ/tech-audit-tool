FROM node:20-alpine

# Install dependencies in /audit directory
WORKDIR /audit

# Copy package files
COPY package.json package-lock.json* ./

# Install dependencies
RUN npm install --production --ignore-scripts

# Copy the ESLint config generator script
COPY generate-eslint-config.js ./

# Set working directory to /project (where the audited project will be mounted)
WORKDIR /project

# Run the generator script
ENTRYPOINT ["node", "/audit/generate-eslint-config.js"]
