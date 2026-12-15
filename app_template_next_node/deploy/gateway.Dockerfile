FROM nginx:1.29-alpine

COPY deploy/nginx/gateway.conf /etc/nginx/conf.d/default.conf
COPY deploy/gateway-entrypoint.sh /usr/local/bin/gateway-entrypoint
RUN chmod 0755 /usr/local/bin/gateway-entrypoint \
  && mkdir -p /etc/nginx/runtime \
  && chown -R nginx:nginx /etc/nginx/runtime \
  && sed -i '1i include /etc/nginx/runtime/shutdown.conf;' /etc/nginx/nginx.conf

EXPOSE 8080
WORKDIR /etc/nginx/runtime
HEALTHCHECK --interval=10s --timeout=3s --retries=3 \
  CMD wget -qO- http://127.0.0.1:8080/api/health/live >/dev/null || exit 1
ENTRYPOINT ["/usr/local/bin/gateway-entrypoint"]
