FROM nginx:1.30-alpine
COPY nginx.conf /etc/nginx/nginx.conf
USER nginx
RUN nginx -t
ENTRYPOINT ["nginx", "-g", "daemon off;"]
CMD []
