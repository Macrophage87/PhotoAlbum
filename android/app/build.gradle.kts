import org.jetbrains.kotlin.gradle.dsl.JvmTarget
import java.util.Properties

// The upload key for Google Play is never in the repository. Whoever builds a release keeps it on their own machine
// and points at it from android/keystore.properties (git-ignored): storeFile, storePassword, keyAlias, keyPassword.
// Without that file the debug build and the tests work as before, and a release bundle is built unsigned.
val keystoreFile = rootProject.file("keystore.properties")
val keystore = Properties().apply { if (keystoreFile.exists()) keystoreFile.inputStream().use { load(it) } }

// Where the album lives. It is built into the app so nobody has to type it, and kept out of the repository: pass
// -PalbumUrl=https://…, or set ALBUM_URL, or put albumUrl=… in keystore.properties. Left out, the app asks for it.
val albumUrl: String = listOf(findProperty("albumUrl") as String?, System.getenv("ALBUM_URL"), keystore.getProperty("albumUrl"))
    .firstOrNull { !it.isNullOrBlank() }?.trim() ?: ""

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
    id("org.jetbrains.kotlin.plugin.compose")
}

android {
    namespace = "com.cieply.album"
    compileSdk = 36

    defaultConfig {
        applicationId = "com.cieply.album"
        // Android 10: the first version with MediaStore.setRequireOriginal, which is what keeps a photo's location.
        minSdk = 29
        targetSdk = 36
        // Play refuses an upload whose number it has seen, so each upload is built with the next one:
        // ./gradlew bundleRelease -PversionCode=2
        versionCode = (findProperty("versionCode") as String?)?.toInt() ?: 1
        versionName = (findProperty("versionName") as String?) ?: "0.1.0"
        buildConfigField("String", "ALBUM_URL", "\"${albumUrl.replace("\\", "").replace("\"", "")}\"")
        // The album's own page for a television (the website's /cast/receiver), as Google's Cast console names it once
        // it is registered there. It is not a secret. Were it blank the app would cast to Google's built-in player,
        // which shows the photos but cannot play music under them.
        buildConfigField("String", "CAST_APP_ID", "\"49AFC5F7\"")
        // The link the album's website uses to hand a sign-in back to this app (see the manifest).
        manifestPlaceholders["appScheme"] = "familyalbum"
        buildConfigField("String", "APP_SCHEME", "\"familyalbum\"")
    }

    signingConfigs {
        // The debug key is kept in the repository on purpose, so every debug build (a laptop's or CI's) installs
        // over the last one. It signs nothing that is released.
        getByName("debug") {
            storeFile = rootProject.file("debug.keystore")
            storePassword = "android"
            keyAlias = "androiddebugkey"
            keyPassword = "android"
        }
        if (keystoreFile.exists()) {
            create("release") {
                storeFile = file(keystore.getProperty("storeFile"))
                storePassword = keystore.getProperty("storePassword")
                keyAlias = keystore.getProperty("keyAlias")
                keyPassword = keystore.getProperty("keyPassword")
            }
        }
    }

    buildTypes {
        debug {
            applicationIdSuffix = ".debug"
            // Its own link, so a debug build installed beside the real one gets its own sign-ins back.
            manifestPlaceholders["appScheme"] = "familyalbum-debug"
            buildConfigField("String", "APP_SCHEME", "\"familyalbum-debug\"")
            versionNameSuffix = "-debug"
        }
        release {
            isMinifyEnabled = false
            signingConfig = signingConfigs.findByName("release")
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    buildFeatures {
        compose = true
        buildConfig = true
    }

    testOptions {
        unitTests {
            // The app's own font and drawables are there for the tests that draw screens.
            isIncludeAndroidResources = true
            all {
                // Drawing every screen to a picture (src/test/.../screens) is slow and wanted only when the looks are
                // being judged: ./gradlew testDebugUnitTest -Pscreenshots. The ordinary run leaves it out.
                if (project.hasProperty("screenshots")) {
                    it.systemProperty("roborazzi.test.record", "true")
                    it.maxHeapSize = "3g"
                    it.testLogging {
                        events("failed")
                        exceptionFormat = org.gradle.api.tasks.testing.logging.TestExceptionFormat.FULL
                    }
                } else {
                    it.exclude("**/screens/**")
                }
            }
        }
    }
}

kotlin {
    compilerOptions {
        jvmTarget.set(JvmTarget.JVM_17)
    }
}

dependencies {
    implementation(platform("androidx.compose:compose-bom:2025.09.00"))
    implementation("androidx.compose.ui:ui")
    implementation("androidx.compose.foundation:foundation")
    implementation("androidx.compose.material3:material3")
    implementation("androidx.activity:activity-compose:1.11.0")
    implementation("androidx.core:core-ktx:1.17.0")
    implementation("androidx.exifinterface:exifinterface:1.4.1")
    implementation("com.squareup.okhttp3:okhttp:4.12.0")
    implementation("androidx.work:work-runtime-ktx:2.12.0")
    // Casting the slideshow to a television, with the route list drawn by the app itself.
    implementation("com.google.android.gms:play-services-cast-framework:22.0.0")
    implementation("androidx.mediarouter:mediarouter:1.9.0")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.11.0")
    // Playing the family's clips inside the app, streamed from the album with the phone's sign-in.
    implementation("androidx.media3:media3-exoplayer:1.8.0")
    implementation("androidx.media3:media3-ui:1.8.0")
    // The album's maps, drawn with MapLibre as the website draws them.
    implementation("org.maplibre.gl:android-sdk:11.13.5")

    testImplementation("junit:junit:4.13.2")
    testImplementation("org.json:json:20240303")
    // Drawing the screens to pictures on the build machine, against a pretend album (see src/test/.../screens).
    testImplementation("org.robolectric:robolectric:4.18.1")
    testImplementation("io.github.takahirom.roborazzi:roborazzi:1.80.0")
    testImplementation("io.github.takahirom.roborazzi:roborazzi-compose:1.80.0")
    testImplementation("androidx.compose.ui:ui-test-junit4")
    testImplementation("com.squareup.okhttp3:mockwebserver:4.12.0")
    debugImplementation("androidx.compose.ui:ui-test-manifest")
}
