#!/bin/bash
set -e
cd "$(dirname "${BASH_SOURCE[0]}")"
docker build -t todoist-mcp:latest .
