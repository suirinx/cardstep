# CardStep R8 rules.
-keepattributes SourceFile,LineNumberTable
-renamesourcefileattribute SourceFile

# kotlinx.serialization generated serializers
-keepattributes *Annotation*, InnerClasses, Signature
-dontnote kotlinx.serialization.AnnotationsKt
-keepclassmembers class kotlinx.serialization.json.** {
    *** Companion;
}
-keepclasseswithmembers class kotlinx.serialization.json.** {
    kotlinx.serialization.KSerializer serializer(...);
}
-keep,includedescriptorclasses class io.github.suirinx.cardstep.**$$serializer { *; }
-keepclassmembers class io.github.suirinx.cardstep.** {
    *** Companion;
}
-keepclasseswithmembers class io.github.suirinx.cardstep.** {
    kotlinx.serialization.KSerializer serializer(...);
}

# WorkManager workers & App Startup initializers
-keep class * extends androidx.work.ListenableWorker {
    public <init>(android.content.Context, androidx.work.WorkerParameters);
}
-keep class * extends androidx.room.RoomDatabase {
    public <init>();
}
-keep class androidx.work.impl.WorkDatabase_Impl { *; }
-keep class * implements androidx.startup.Initializer {
    public <init>();
}

# BouncyCastle lightweight crypto (SCrypt, HKDF, AES-GCM)
-keep class org.bouncycastle.crypto.generators.SCrypt { *; }
-keep class org.bouncycastle.crypto.generators.HKDFBytesGenerator { *; }
-dontwarn org.bouncycastle.**

# OkHttp optional platform integrations
-dontwarn okhttp3.**
-dontwarn okio.**
-dontwarn org.conscrypt.**
-dontwarn org.openjsse.**
-dontwarn org.bouncycastle.jsse.**
