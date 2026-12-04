pluginManagement {
    repositories {
        google()
        mavenCentral {
            providers.gradleProperty("coucou.mavenCentralMirror").orNull?.let { setUrl(it) }
        }
        gradlePluginPortal()
    }
}
dependencyResolutionManagement {
    repositoriesMode.set(RepositoriesMode.FAIL_ON_PROJECT_REPOS)
    repositories {
        google()
        mavenCentral {
            providers.gradleProperty("coucou.mavenCentralMirror").orNull?.let { setUrl(it) }
        }
    }
}
rootProject.name = "coucou-android"
include(":app")
