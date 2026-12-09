import 'package:flutter/widgets.dart';

/// The words iOS itself shows in the Shortcuts app, in the iPhone's own language (not the app's): the setup's
/// pictures use them so the person finds the same words on their screen (decision 0069). Arabic ones are taken from
/// Apple's Arabic Shortcuts guide (support.apple.com/ar-eg/guide/shortcuts); a word the guide does not show stays in
/// English until it is read off an iPhone set to Arabic.
final class IosUiLabels {
  const IosUiLabels._(this._arabic);

  /// The labels of the iPhone's language, read from the platform, not from the app's choice.
  factory IosUiLabels.ofPlatform() => IosUiLabels._(
    WidgetsBinding.instance.platformDispatcher.locale.languageCode == 'ar',
  );

  final bool _arabic;

  bool get arabic => _arabic;

  String get shortcuts => _arabic ? 'الاختصارات' : 'Shortcuts';
  String get automation => _arabic ? 'التحكم التلقائي' : 'Automation';
  String get message => _arabic ? 'الرسالة' : 'Message';
  String get contains => _arabic ? 'تحتوي على' : 'contains';
  String get sender => _arabic ? 'المرسل' : 'Sender';
  String get done => _arabic ? 'تم' : 'Done';
  String get privacy => _arabic ? 'الخصوصية' : 'Privacy';

  // Not in Apple's Arabic guide yet: English on every iPhone until checked on one set to Arabic.
  String get edit => 'Edit';
  String get addShortcut => 'Add Shortcut';
  String get whenIReceive => 'When I receive a message where';
  String get confirmBeforeRun => 'Confirm Before Run';
  String get running => 'Running…';
  String get now => 'now';
  String get screenTime => 'Screen Time';
  String get seeAllActivity => 'See All App & Website Activity';
  String get notifications => 'Notifications';
  String get settings => _arabic ? 'الإعدادات' : 'Settings';
}
