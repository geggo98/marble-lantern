import org.teavm.gradle.api.JSModuleType

// Throwaway spike: a signalling handler compiled by TeaVM to JS and to Wasm GC (copy of the setup in teavm-web).
plugins {
    java
    id("org.teavm") version "0.16.0"
}

tasks.withType<JavaCompile>().configureEach {
    options.release = 25
    options.encoding = "UTF-8"
}

dependencies {
    teavm(teavm.libs.jsoApis)
}

teavm {
    all {
        mainClass = "spike.Signal"
    }
    js {
        moduleType = JSModuleType.ES2015
        targetFileName = "signal-java.js"
    }
    wasmGC {
        targetFileName = "signal-java.wasm"
        copyRuntime = true
    }
}
