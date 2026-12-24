import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:crypto/crypto.dart';
import 'package:flutter_test/flutter_test.dart';

/// The icon and the start screen are the brand's in every size a phone or a store asks for, never the template's.
void main() {
  const res = 'android/app/src/main/res';
  const icons = 'ios/Runner/Assets.xcassets/AppIcon.appiconset';

  (int, int) sizeOf(String path) {
    final header = ByteData.sublistView(File(path).readAsBytesSync(), 16, 24);
    return (header.getUint32(0), header.getUint32(4));
  }

  test('no icon is the one `flutter create` wrote', () {
    const template = {
      '7770183009e914112de7d8ef1d235a6a30c5834424858e0d2f8253f6b8d31926',
      '3c34e1f298d0c9ea3455d46db6b7759c8211a49e9ec6e44b635fc5c87dfb4180',
    };
    for (final path in [
      '$icons/Icon-App-1024x1024@1x.png',
      '$res/mipmap-xxxhdpi/ic_launcher.png',
    ]) {
      final digest = '${sha256.convert(File(path).readAsBytesSync())}';
      expect(template, isNot(contains(digest)), reason: path);
    }
  });

  test('Android has every density, and the layers of an adaptive icon', () {
    for (final (density, scale) in [
      ('mdpi', 1.0),
      ('hdpi', 1.5),
      ('xhdpi', 2.0),
      ('xxhdpi', 3.0),
      ('xxxhdpi', 4.0),
    ]) {
      for (final (name, dp) in [
        ('ic_launcher', 48),
        ('ic_launcher_foreground', 108),
        ('ic_launcher_monochrome', 108),
      ]) {
        final side = (dp * scale).round();
        expect(sizeOf('$res/mipmap-$density/$name.png'), (side, side));
      }
      expect(File('$res/drawable-$density/launch_mark.png').existsSync(), true);
    }
    final adaptive = File('$res/mipmap-anydpi-v26/ic_launcher.xml');
    expect(adaptive.readAsStringSync(), contains('<monochrome'));
  });

  test('the iPhone has every size, without transparency', () {
    final contents = jsonDecode(
      File('$icons/Contents.json').readAsStringSync(),
    ) as Map<String, Object?>;
    for (final image in contents['images']! as List<Object?>) {
      final entry = image! as Map<String, Object?>;
      final file = entry['filename']! as String;
      final size = entry['size']! as String;
      final scale = entry['scale']! as String;
      final side =
          (double.parse(size.split('x').first) *
                  int.parse(scale.replaceAll('x', '')))
              .round();
      expect(sizeOf('$icons/$file'), (side, side), reason: file);
      // Colour type 2 is RGB: the App Store refuses an icon with an alpha channel.
      expect(File('$icons/$file').readAsBytesSync()[25], 2, reason: file);
    }
  });
}
