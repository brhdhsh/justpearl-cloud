# Compatibility

This file lists what was actually checked against Fabric's metadata on 2026-12-29 and what was built.

| Minecraft version | Fabric Loader | Fabric API | Mappings used | Status |
| --- | --- | --- | --- | --- |
| 1.21.8 | 0.20.1 | 0.136.1+1.21.8 | Mojang official mappings (Loom `officialMojangMappings()`) | Built into `dist/justpearl-cloud-controller-1.0.0.jar` |
| 26.3 | 0.20.1 (published) | 0.170.0+26.3 (published) | No Yarn build listed by meta.fabricmc.net for 26.3 at the time of check | Not built. Source not adapted or tested. |
| 26.4.x | Published | 0.170.1+26.4.1 (published) | - | Not built. Source not adapted or tested. |

Notes:

- The Fabric mod metadata declares `"minecraft": "~1.21.8"`, so the built jar loads on 1.21.8 only.
- Fabric API and Fabric Loader exist for 26.3 and 26.4.x (checked on maven.fabricmc.net and
  meta.fabricmc.net), but the code in this repository was not compiled against those versions. API
  changes between 1.21.8 and 26.x may need source changes. Do not treat 26.x as supported until a
  separate build and test is done.
- Yarn mappings were not used. The project uses Mojang's official mappings, which the Fabric example
  mod uses for 1.21.8. The newest Yarn entry returned for 1.21.8 was `1.21.8+build.1`.
- Build verified with: Gradle 9.9.4 and Fabric Loom 1.20.2 (`net.fabricmc.fabric-loom-remap`) running on
  Temurin JDK 25.0.5.1+2 (Loom 1.20.2 requires a Java 25 JVM for Gradle). The mod bytecode targets
  Java 21 (`options.release = 21`), which is what Minecraft 1.21.8 requires.
- Build command: `./gradlew build --no-daemon` -> `BUILD SUCCESSFUL`. Output: the remapped production jar
  (first build SHA-256 `2277fa3a712b5ee888878780aadfef6150efbad7bb77572b3bc763c63e698724`). The jar contains intermediary
  (`class_...`) references, so it is the remapped production jar.
- The shipped `dist/justpearl-cloud-controller-1.0.0.jar` (31,402 bytes, SHA-256
  `24a58909dfb8ca0284f7e089f825056a27611810862f3e3f4da4cfdbe6d3e09a`) is that exact Loom build with one metadata edit:
  the `homepage` field in `fabric.mod.json` inside the jar was changed from the placeholder repository
  `gpt841/justpearl-cloud` to the real repository `brhdhsh/justpearl-cloud`, and the archive was repacked with
  Python's `zipfile`. No class files were changed. Rebuild with `./gradlew build` to regenerate it with the same
  homepage (source: `src/main/resources/fabric.mod.json`).
- Runtime verification: not run in a Minecraft client in this environment. The mod compiled and
  remapped, and its protocol logic follows `docs/PROTOCOL.md`, but live pairing and WebSocket
  behaviour inside Minecraft must be checked by a player with a running 1.21.8 client.
- The mod is client-side only. It does not need to be installed on the server. It adds no mixins.
