# Keep all native Expo module Views (including Views that subclass TextureView/View directly like expo-gl GLView)
-keep class expo.modules.gl.** { *; }
-keep class expo.modules.nbtactile.** { *; }
-keepclasseswithmembernames,includedescriptorclasses class expo.modules.nbtactile.NbPreviewNative {
  native <methods>;
}

-keepclassmembers class * extends android.view.View {
  public <init>(android.content.Context);
  public <init>(android.content.Context, expo.modules.kotlin.AppContext);
}

-keepnames class * extends android.view.View
