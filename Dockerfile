# Images de base épinglées par empreinte (index multi-architecture) : même
# construction partout, sauf les mises à niveau ciblées de paquets Debian de l'étape
# finale (version du jour de Debian, SECURITY.md) ; Dependabot propose chaque
# nouvelle empreinte en PR. Chaque mise à niveau ciblée ne touche que son paquet
# (APT::Get::Upgrade-By-Source-Package=false) : sinon apt mettrait aussi à niveau
# les autres paquets installés de la même source, et leur propre étape, les trouvant
# déjà corrigés, arrêterait la construction.
FROM --platform=$BUILDPLATFORM maven:3.10-eclipse-temurin-25@sha256:b4410cb65ff3657c711920266bb61a6aa66604e844a60de1524410bf90c30a3e AS solveur
WORKDIR /build
COPY solver/pom.xml solver/pom.xml
COPY solver/src solver/src
RUN mvn -B -ntp -f solver/pom.xml verify \
      org.codehaus.mojo:license-maven-plugin:add-third-party \
      org.codehaus.mojo:license-maven-plugin:download-licenses \
 && mkdir -p LICENCES-JAVA/textes \
 && cp solver/target/generated-sources/license/THIRD-PARTY.txt LICENCES-JAVA/ \
 && cp solver/target/generated-resources/licenses.xml LICENCES-JAVA/ \
 && cp solver/target/generated-resources/licenses/* LICENCES-JAVA/textes/ \
 && test -s solver/target/karafun-solver.jar

FROM eclipse-temurin:25-jdk@sha256:ce2ef9d2d67a68de5e196d4de9d743327c44a10b57fe02ec39f572c652cacfd3 AS jre
RUN jlink --add-modules java.base,java.xml,java.logging,java.management,jdk.management,jdk.unsupported \
      --strip-debug --no-header-files --no-man-pages --compress=zip-6 \
      --output /solver-runtime \
 && /solver-runtime/bin/java --version

FROM --platform=$BUILDPLATFORM node:26-trixie-slim@sha256:e6bedef217677b276c591795e169840edd9096dbf13f29df8ef8d1856b8820bc AS deps
ARG VERSION
ARG COMMIT
ARG BUILT_AT
WORKDIR /src
COPY package.json package-lock.json ./
# Aucun script d'installation des dépendances : aucune n'en a besoin, et un
# paquet piégé ne peut rien exécuter pendant la construction.
RUN npm ci --omit=dev --no-audit --no-fund --ignore-scripts
COPY . .
RUN node scripts/preparer-livrable.js /livrable \
 && cp -R node_modules /livrable/node_modules

FROM node:26-trixie-slim@sha256:e6bedef217677b276c591795e169840edd9096dbf13f29df8ef8d1856b8820bc
ARG VERSION
ARG COMMIT
ARG BUILT_AT
LABEL org.opencontainers.image.title="karafun-plus" \
      org.opencontainers.image.source="https://github.com/jpfroud/karafun-plus" \
      org.opencontainers.image.licenses="Unlicense" \
      org.opencontainers.image.version="${VERSION}" \
      org.opencontainers.image.revision="${COMMIT}" \
      org.opencontainers.image.created="${BUILT_AT}"
ENV KARAOKE_MODE=server \
    KARAOKE_BIND=0.0.0.0 \
    KARAOKE_PUBLIC_BIND=0.0.0.0 \
    KARAOKE_CLIENT_IP_HEADER=x-real-ip \
    TZ=Europe/Paris
WORKDIR /app
COPY --from=deps /livrable/ ./
COPY --from=solveur /build/solver/target/karafun-solver.jar solver/karafun-solver.jar
COPY --from=solveur /build/LICENCES-JAVA/ LICENCES-JAVA/
COPY --from=jre /solver-runtime/ solver-runtime/
# Correctif de zlib publié par Debian (CVE-2026-76844, CVE-2026-85091) que
# l'image node:26-trixie-slim n'embarque pas encore (zlib1g +b1 au 16 novembre
# 2026). Mise à niveau de ce seul paquet, puis version vérifiée : un miroir de
# Debian en retard (une architecture à la traîne) laisserait sinon l'ancienne,
# sans erreur. À retirer dès que l'empreinte de l'image de base contient le
# correctif : la construction échoue alors en le disant. Le retrait se fait dans
# la PR d'empreinte de Dependabot elle-même, qui se fusionne ensuite à la main :
# sans l'étape, l'ancienne empreinte, gardée, serait refusée par Trivy (SECURITY.md).
RUN corrige=1:1.3.dfsg+really1.3.1-1+deb13u1 \
 && if dpkg --compare-versions "$(dpkg-query -W -f='${Version}' zlib1g)" ge "$corrige"; then \
      echo "zlib1g de l'image de base déjà corrigé : retirer cette étape dans cette même PR (SECURITY.md)." >&2; exit 1; \
    fi \
 && apt-get update \
 && apt-get install -y --no-install-recommends -o APT::Get::Upgrade-By-Source-Package=false --only-upgrade zlib1g \
 && rm -rf /var/lib/apt/lists/* \
 && if ! dpkg --compare-versions "$(dpkg-query -W -f='${Version}' zlib1g)" ge "$corrige"; then \
      echo "zlib1g sans le correctif de Debian ($corrige) après la mise à niveau : construction arrêtée." >&2; exit 1; \
    fi
# Correctif de la libzstd1 de Debian (CVE-2026-124851, DSA-6657-1) que l'image
# node:26-trixie-slim n'embarque pas encore (1.5.7+dfsg-1 au 26 novembre 2026).
# Mise à niveau de ce seul paquet, puis version vérifiée : un miroir de Debian en
# retard laisserait sinon l'ancienne, sans erreur. À retirer dès que l'empreinte de
# l'image de base contient le correctif : la construction échoue alors en le disant,
# et le retrait se fait dans la PR d'empreinte de Dependabot (SECURITY.md).
RUN corrige=1.5.7+dfsg-1+deb13u1 \
 && if dpkg --compare-versions "$(dpkg-query -W -f='${Version}' libzstd1)" ge "$corrige"; then \
      echo "libzstd1 de l'image de base déjà corrigé : retirer cette étape dans cette même PR (SECURITY.md)." >&2; exit 1; \
    fi \
 && apt-get update \
 && apt-get install -y --no-install-recommends -o APT::Get::Upgrade-By-Source-Package=false --only-upgrade libzstd1 \
 && rm -rf /var/lib/apt/lists/* \
 && if ! dpkg --compare-versions "$(dpkg-query -W -f='${Version}' libzstd1)" ge "$corrige"; then \
      echo "libzstd1 sans le correctif de Debian ($corrige) après la mise à niveau : construction arrêtée." >&2; exit 1; \
    fi
# Correctif d'OpenSSL publié par Debian (CVE-2026-107494, CVE-2026-124709) que
# l'image node:26-trixie-slim n'embarque pas encore (3.5.7-1~deb13u3 au
# 6 décembre 2026), pour ses deux paquets installés, libssl3t64 et
# openssl-provider-legacy : une étape chacun. Mise à niveau de ce seul paquet, puis
# version vérifiée : un miroir de Debian en retard laisserait sinon l'ancienne,
# sans erreur. À retirer dès que l'empreinte de l'image de base contient le
# correctif : la construction échoue alors en le disant, et le retrait se fait
# dans la PR d'empreinte de Dependabot (SECURITY.md).
RUN corrige=3.5.10-1~deb13u1 \
 && if dpkg --compare-versions "$(dpkg-query -W -f='${Version}' libssl3t64)" ge "$corrige"; then \
      echo "libssl3t64 de l'image de base déjà corrigé : retirer cette étape dans cette même PR (SECURITY.md)." >&2; exit 1; \
    fi \
 && apt-get update \
 && apt-get install -y --no-install-recommends -o APT::Get::Upgrade-By-Source-Package=false --only-upgrade libssl3t64 \
 && rm -rf /var/lib/apt/lists/* \
 && if ! dpkg --compare-versions "$(dpkg-query -W -f='${Version}' libssl3t64)" ge "$corrige"; then \
      echo "libssl3t64 sans le correctif de Debian ($corrige) après la mise à niveau : construction arrêtée." >&2; exit 1; \
    fi
RUN corrige=3.5.10-1~deb13u1 \
 && if dpkg --compare-versions "$(dpkg-query -W -f='${Version}' openssl-provider-legacy)" ge "$corrige"; then \
      echo "openssl-provider-legacy de l'image de base déjà corrigé : retirer cette étape dans cette même PR (SECURITY.md)." >&2; exit 1; \
    fi \
 && apt-get update \
 && apt-get install -y --no-install-recommends -o APT::Get::Upgrade-By-Source-Package=false --only-upgrade openssl-provider-legacy \
 && rm -rf /var/lib/apt/lists/* \
 && if ! dpkg --compare-versions "$(dpkg-query -W -f='${Version}' openssl-provider-legacy)" ge "$corrige"; then \
      echo "openssl-provider-legacy sans le correctif de Debian ($corrige) après la mise à niveau : construction arrêtée." >&2; exit 1; \
    fi
# Correctif de la glibc publié par Debian (CVE-2026-136270) que l'image
# node:26-trixie-slim n'embarque pas encore (2.41-12+deb13u4 au 14 décembre 2026),
# pour ses deux paquets installés, libc6 et libc-bin : une étape chacun (libc-bin
# accepte toute libc6 2.41, l'une monte sans l'autre). Mise à niveau de ce seul
# paquet, puis version vérifiée : un miroir de Debian en retard laisserait sinon
# l'ancienne, sans erreur. À retirer dès que l'empreinte de l'image de base
# contient le correctif : la construction échoue alors en le disant, et le retrait
# se fait dans la PR d'empreinte de Dependabot (SECURITY.md).
RUN corrige=2.41-12+deb13u6 \
 && if dpkg --compare-versions "$(dpkg-query -W -f='${Version}' libc6)" ge "$corrige"; then \
      echo "libc6 de l'image de base déjà corrigé : retirer cette étape dans cette même PR (SECURITY.md)." >&2; exit 1; \
    fi \
 && apt-get update \
 && apt-get install -y --no-install-recommends -o APT::Get::Upgrade-By-Source-Package=false --only-upgrade libc6 \
 && rm -rf /var/lib/apt/lists/* \
 && if ! dpkg --compare-versions "$(dpkg-query -W -f='${Version}' libc6)" ge "$corrige"; then \
      echo "libc6 sans le correctif de Debian ($corrige) après la mise à niveau : construction arrêtée." >&2; exit 1; \
    fi
RUN corrige=2.41-12+deb13u6 \
 && if dpkg --compare-versions "$(dpkg-query -W -f='${Version}' libc-bin)" ge "$corrige"; then \
      echo "libc-bin de l'image de base déjà corrigé : retirer cette étape dans cette même PR (SECURITY.md)." >&2; exit 1; \
    fi \
 && apt-get update \
 && apt-get install -y --no-install-recommends -o APT::Get::Upgrade-By-Source-Package=false --only-upgrade libc-bin \
 && rm -rf /var/lib/apt/lists/* \
 && if ! dpkg --compare-versions "$(dpkg-query -W -f='${Version}' libc-bin)" ge "$corrige"; then \
      echo "libc-bin sans le correctif de Debian ($corrige) après la mise à niveau : construction arrêtée." >&2; exit 1; \
    fi
# Correctif de shadow publié par Debian (CVE-2026-150246) que l'image
# node:26-trixie-slim n'embarque pas encore (1:4.17.4-2 au 18 décembre 2026),
# pour ses deux paquets installés, login.defs et passwd : une étape chacun
# (passwd dépend de login.defs sans version, l'un monte sans l'autre). Mise à
# niveau de ce seul paquet, puis version vérifiée : un miroir de Debian en retard
# laisserait sinon l'ancienne, sans erreur. À retirer dès que l'empreinte de
# l'image de base contient le correctif : la construction échoue alors en le
# disant, et le retrait se fait dans la PR d'empreinte de Dependabot (SECURITY.md).
RUN corrige=1:4.17.5-0+deb13u1 \
 && if dpkg --compare-versions "$(dpkg-query -W -f='${Version}' login.defs)" ge "$corrige"; then \
      echo "login.defs de l'image de base déjà corrigé : retirer cette étape dans cette même PR (SECURITY.md)." >&2; exit 1; \
    fi \
 && apt-get update \
 && apt-get install -y --no-install-recommends -o APT::Get::Upgrade-By-Source-Package=false --only-upgrade login.defs \
 && rm -rf /var/lib/apt/lists/* \
 && if ! dpkg --compare-versions "$(dpkg-query -W -f='${Version}' login.defs)" ge "$corrige"; then \
      echo "login.defs sans le correctif de Debian ($corrige) après la mise à niveau : construction arrêtée." >&2; exit 1; \
    fi
RUN corrige=1:4.17.5-0+deb13u1 \
 && if dpkg --compare-versions "$(dpkg-query -W -f='${Version}' passwd)" ge "$corrige"; then \
      echo "passwd de l'image de base déjà corrigé : retirer cette étape dans cette même PR (SECURITY.md)." >&2; exit 1; \
    fi \
 && apt-get update \
 && apt-get install -y --no-install-recommends -o APT::Get::Upgrade-By-Source-Package=false --only-upgrade passwd \
 && rm -rf /var/lib/apt/lists/* \
 && if ! dpkg --compare-versions "$(dpkg-query -W -f='${Version}' passwd)" ge "$corrige"; then \
      echo "passwd sans le correctif de Debian ($corrige) après la mise à niveau : construction arrêtée." >&2; exit 1; \
    fi
# L'application n'utilise que node : npm, npx, corepack et yarn de l'image de
# base (et leurs propres dépendances, souvent signalées vulnérables) sont retirés.
RUN rm -rf /usr/local/lib/node_modules /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack \
      /usr/local/bin/yarn /usr/local/bin/yarnpkg /opt/yarn-v* \
 && mkdir data journal && chown node:node data journal && chmod 0700 data journal
USER node
VOLUME ["/app/data", "/app/journal"]
EXPOSE 3000 3001
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:3001/healthz').then(r => process.exit(r.status === 200 ? 0 : 1), () => process.exit(1))"]
CMD ["node", "server.js", "--no-open"]
