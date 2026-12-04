# Optional image for the external music gateway (P46, Docker secondary path).
#
# The gateway is shipped as a release tarball, which contains the gateway and
# its pinned standalone helpers. The tarball is not in git, so copy the one for
# the Docker host architecture next to this file first:
#
#   cp dist/rostalk-music-gateway_<version>_linux_amd64.tar.gz \
#       deploy/docker/music-gateway.tar.gz
#   docker compose -f deploy/docker/compose.yaml --profile music up -d --build
#
# The systemd installer (deploy/install.sh --gateway-tar) is the main path; this
# image only makes the same binary reachable in the compose stack.
FROM debian:12-slim

RUN apt-get update \
	&& apt-get install -y --no-install-recommends ca-certificates \
	&& rm -rf /var/lib/apt/lists/* \
	&& useradd --system --uid 10001 --create-home --home-dir /home/rostalk \
		--shell /usr/sbin/nologin rostalk

COPY music-gateway.tar.gz /tmp/music-gateway.tar.gz
RUN mkdir -p /opt/rostalk-music-gateway \
	&& tar -xzf /tmp/music-gateway.tar.gz -C /opt/rostalk-music-gateway \
	&& chmod 0755 /opt/rostalk-music-gateway/bin/* \
	&& ln -s /opt/rostalk-music-gateway/bin/rostalk-music-gateway /usr/local/bin/rostalk-music-gateway \
	&& rm /tmp/music-gateway.tar.gz

USER rostalk
WORKDIR /home/rostalk
ENV HOME=/home/rostalk \
	XDG_CACHE_HOME=/home/rostalk/.cache \
	PATH=/opt/rostalk-music-gateway/bin:/usr/local/bin:/usr/bin:/bin

ENTRYPOINT ["/usr/local/bin/rostalk-music-gateway"]
