# Images de base épinglées par empreinte (index multi-architecture) : même
# construction partout, sauf les mises à niveau ciblées de paquets Debian que l'étape
# finale fait parfois (version du jour de Debian, SECURITY.md) ; Dependabot propose chaque
# nouvelle empreinte en PR. Chaque mise à niveau ciblée ne touche que son paquet
# (APT::Get::Upgrade-By-Source-Package=false) : sinon apt mettrait aussi à niveau
# les autres paquets installés de la même source, et leur propre étape, les trouvant
# déjà corrigés, arrêterait la construction.
FROM --platform=$BUILDPLATFORM maven:3.10-eclipse-temurin-25@sha256:76d19431f9ac48f100fc7b0ba10590c643816dfbe302edc8edeca954c4772cbd AS solveur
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

FROM eclipse-temurin:25-jdk@sha256:a3004be8af9de358fb952d3535a3c3475d16d32430b9dff29f91a6fb8f9c8677 AS jre
RUN jlink --add-modules java.base,java.xml,java.logging,java.management,jdk.management,jdk.unsupported \
      --strip-debug --no-header-files --no-man-pages --compress=zip-6 \
      --output /solver-runtime \
 && /solver-runtime/bin/java --version

FROM --platform=$BUILDPLATFORM node:26-trixie-slim@sha256:a74d637856659a6f5bb7e8e815a0c9c0be1901711ae0d0279c1e8a53e8d0c27e AS deps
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

FROM node:26-trixie-slim@sha256:a74d637856659a6f5bb7e8e815a0c9c0be1901711ae0d0279c1e8a53e8d0c27e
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
