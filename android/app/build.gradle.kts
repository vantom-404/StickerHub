plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

android {
    namespace = "dev.stickerhub.stickers"
    compileSdk = 36

    defaultConfig {
        // Application ID — must NOT start with "com.whatsapp" (official
        // sample enforces this; WhatsApp also rejects such authorities).
        applicationId = "dev.stickerhub.stickers"
        minSdk = 21
        // targetSdk 36: Google Play requires targetSdk 36+ for new apps
        // and updates (since 2026-08-31). Phase 3.5 bumped 34 → 36.
        // The official WhatsApp sample targets 30, which is outdated and
        // must NOT be copied (contract doc §7).
        targetSdk = 36
        versionCode = 10
        versionName = "1.9.0"

        // ContentProvider authority, derived from the applicationId as the
        // official contract requires (must start with the package name).
        // Exposed as BuildConfig.CONTENT_PROVIDER_AUTHORITY.
        buildConfigField("String", "CONTENT_PROVIDER_AUTHORITY",
            "\"dev.stickerhub.stickers.stickercontentprovider\"")
        manifestPlaceholders["contentProviderAuthority"] =
            "dev.stickerhub.stickers.stickercontentprovider"
    }

    buildFeatures {
        buildConfig = true
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro",
            )
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_1_8
        targetCompatibility = JavaVersion.VERSION_1_8
    }

    kotlinOptions {
        jvmTarget = "1.8"
    }

    // The official sample requires this: aapt must NOT compress WebP, or
    // AssetFileDescriptor reads through the ContentProvider break.
    // (No sticker WebP is bundled in this app — files are downloaded — but
    // the option is kept for any bundled WebP, e.g. the launcher assets,
    // and to match the contract, checklist item 14.)
    androidResources {
        noCompress += "webp"
    }

    packaging {
        resources {
            excludes += "/META-INF/{AL2.0,LGPL2.1}"
            // androidx.lifecycle:lifecycle-common:2.8.5 and
            // androidx.annotation:annotation:1.8.0 both ship the identical
            // Kotlin/Native metadata markers (e.g.
            // nonJvmMain/default/linkdata/package_androidx/0_androidx.knm,
            // root_package/0_.knm, commonMain equivalents). These are
            // metadata only (no code; the JVM classes come from the -jvm
            // artifacts) and the duplicates block mergeDebugJavaResource
            // on any machine with this dependency set. Exclude the whole
            // multiplatform metadata trees — the standard AGP workaround.
            excludes += "nonJvmMain/**"
            excludes += "commonMain/**"
            excludes += "META-INF/kotlin-project-structure-metadata.json"
        }
    }
}

dependencies {
    // AndroidX only + platform APIs. No third-party libraries at all:
    // networking is HttpURLConnection, JSON is org.json (platform),
    // images are BitmapFactory / ImageDecoder (platform). This keeps the
    // build reproducible with no paid or vendored dependencies.
    implementation("androidx.core:core-ktx:1.13.1")
    implementation("androidx.appcompat:appcompat:1.7.0")
    implementation("com.google.android.material:material:1.12.0")
    implementation("androidx.recyclerview:recyclerview:1.3.2")
    implementation("androidx.lifecycle:lifecycle-runtime-ktx:2.8.5")
    implementation("androidx.constraintlayout:constraintlayout:2.1.4")
}
