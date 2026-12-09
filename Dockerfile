# syntax=docker/dockerfile:1

# Build stages run on the build host's native platform and cross-compile, so
# multi-architecture images (linux/amd64, linux/arm64) need no emulation.

FROM --platform=$BUILDPLATFORM node:25-alpine@sha256:bdf2cca6fe3dabd014ea60163eca3f0f7015fbd5c7ee1b0e9ccb4ced6eb02ef4 AS web
WORKDIR /src/web
COPY web/package.json web/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY web/ ./
RUN npm run build

FROM --platform=$BUILDPLATFORM golang:1.27-alpine@sha256:cf2fc05a29c7c40e7e14c6528ed5ca016d2b82daa1104c8004d9679589c7ed4d AS server
ARG TARGETOS
ARG TARGETARCH
ARG VERSION=dev
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY cmd/ cmd/
COPY internal/ internal/
RUN CGO_ENABLED=0 GOOS=$TARGETOS GOARCH=$TARGETARCH \
    go build -trimpath -ldflags "-s -w -X main.version=${VERSION}" \
    -o /out/gaming-table ./cmd/gaming-table \
 && mkdir -p /out/data

FROM gcr.io/distroless/static-debian13:nonroot@sha256:8ce6dd87e9823c5b48dcfb2c8604714ccb351ce59607327bcc4957448da279b5
LABEL org.opencontainers.image.title="gaming-table" \
      org.opencontainers.image.description="Self-hosted, video-first virtual tabletop" \
      org.opencontainers.image.licenses="AGPL-3.0-only" \
      org.opencontainers.image.source="https://github.com/chryzmo/gaming-table"
COPY --from=server /out/gaming-table /app/gaming-table
COPY --from=web /src/web/dist /app/web
COPY --from=server --chown=65532:65532 /out/data /data
COPY LICENSE /app/LICENSE
ENV GT_ADDR=:8080 \
    GT_DATA_DIR=/data \
    GT_WEB_DIR=/app/web
VOLUME /data
EXPOSE 8080
USER nonroot:nonroot
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD ["/app/gaming-table", "healthcheck"]
ENTRYPOINT ["/app/gaming-table"]
CMD ["serve"]
