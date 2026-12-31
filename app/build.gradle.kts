plugins {
    id("com.android.application")
}

// 1.1 and 1.2 were built by hand, so the first build on GitHub is 1.3.
// Each automatic build on GitHub gets a higher version number, so the phone accepts it as an update.
val buildNumber = System.getenv("GITHUB_RUN_NUMBER")?.toIntOrNull()?.plus(2) ?: 2

android {
    namespace = "lt.strikkz.kinopolka"
    compileSdk = 35

    defaultConfig {
        applicationId = "lt.strikkz.kinopolka"
        minSdk = 26
        targetSdk = 35
        versionCode = buildNumber
        versionName = "1.$buildNumber"
    }

    // A fixed signing key: every new build installs over the old one without deleting it.
    signingConfigs {
        create("release") {
            storeFile = file("kinopolka.jks")
            storePassword = "kinopolka"
            keyAlias = "kinopolka"
            keyPassword = "kinopolka"
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            signingConfig = signingConfigs.getByName("release")
        }
        debug {
            signingConfig = signingConfigs.getByName("release")
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_1_8
        targetCompatibility = JavaVersion.VERSION_1_8
    }

    lint {
        abortOnError = false
        checkReleaseBuilds = false
    }
}
