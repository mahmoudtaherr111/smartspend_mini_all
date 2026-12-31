import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:smartspend_api/smartspend_api.dart';
import 'package:smartspend_ui/smartspend_ui.dart';

import '../../core/preferences.dart';
import '../../l10n/app_localizations.dart';
import '../auth/session_controller.dart';
import 'support_providers.dart';

/// Help Center Screen with FAQs, support ticket submission, and draft recovery (SUP-01, SUP-02).
class HelpCenterScreen extends ConsumerStatefulWidget {
  const HelpCenterScreen({super.key});

  static const path = '/more/help';

  @override
  ConsumerState<HelpCenterScreen> createState() => _HelpCenterScreenState();
}

class _HelpCenterScreenState extends ConsumerState<HelpCenterScreen> {
  final _subjectController = TextEditingController();
  final _messageController = TextEditingController();
  String? _subjectError;
  String? _messageError;
  bool _submitting = false;
  Timer? _draftTimer;

  List<({String q, String a})> get _faqs {
    final l10n = AppLocalizations.of(context);
    return [
      (q: l10n.appHowDoIRecordMy, a: l10n.appTypeASentenceRecordYour),
      (q: l10n.helpFaqCaptureQ, a: l10n.helpFaqCaptureA),
      (q: l10n.appHowDoIChangeWhen, a: l10n.appFromMoreMoneyPreferencesChoose),
      (q: l10n.helpFaqPaydayLeftQ, a: l10n.helpFaqPaydayLeftA),
      (q: l10n.helpFaqCardsQ, a: l10n.helpFaqCardsA),
      (q: l10n.appIsMyFinancialDataSafe, a: l10n.appOnlyYourAccountCanReach),
    ];
  }

  @override
  void initState() {
    super.initState();
    _loadDraft();
    _subjectController.addListener(_onFieldChanged);
    _messageController.addListener(_onFieldChanged);
  }

  @override
  void dispose() {
    _draftTimer?.cancel();
    _subjectController.dispose();
    _messageController.dispose();
    super.dispose();
  }

  String? get _accountKey => switch (ref.read(sessionProvider)) {
    SignedIn(:final user?) => accountKeyOf(user),
    _ => null,
  };

  Future<void> _loadDraft() async {
    final draft =
        (await ref.read(preferencesStoreProvider).read()).supportDraft;
    if (!mounted) return;
    final account = _accountKey;
    if (draft.accountKey != null &&
        account != null &&
        draft.accountKey != account) {
      return;
    }
    if (_subjectController.text.isEmpty) {
      _subjectController.text = draft.subject;
    }
    if (_messageController.text.isEmpty) {
      _messageController.text = draft.message;
    }
  }

  void _onFieldChanged() {
    _draftTimer?.cancel();
    _draftTimer = Timer(const Duration(milliseconds: 500), _saveDraft);
  }

  Future<void> _saveDraft() => _writeDraft(
    SupportDraft(
      accountKey: _accountKey,
      subject: _subjectController.text,
      message: _messageController.text,
    ),
  );

  Future<void> _writeDraft(SupportDraft draft) async {
    final store = ref.read(preferencesStoreProvider);
    await store.write((await store.read()).copyWith(supportDraft: draft));
  }

  Future<void> _submitTicket() async {
    final l10n = AppLocalizations.of(context);
    final subject = _subjectController.text.trim();
    final message = _messageController.text.trim();
    if (subject.isEmpty || message.isEmpty) {
      setState(() {
        _subjectError = subject.isEmpty ? l10n.helpTicketSubjectTooShort : null;
        _messageError = message.isEmpty ? l10n.helpTicketMessageTooShort : null;
      });
      showSmartSpendNotice(context, l10n.supportMessageRequired);
      return;
    }
    if (subject.length < 3 || message.length < 10) {
      setState(() {
        _subjectError = subject.length < 3
            ? l10n.helpTicketSubjectTooShort
            : null;
        _messageError = message.length < 10
            ? l10n.helpTicketMessageTooShort
            : null;
      });
      return;
    }

    setState(() {
      _subjectError = null;
      _messageError = null;
      _submitting = true;
    });
    try {
      await ref
          .read(supportRepositoryProvider)
          .createTicket(subject: subject, message: message);
      _subjectController.clear();
      _messageController.clear();
      _draftTimer?.cancel();
      await _writeDraft(const SupportDraft());

      if (mounted) {
        ref.invalidate(mySupportTicketsProvider);
        showSmartSpendNotice(
          context,
          AppLocalizations.of(context).appYourTicketWasSent,
        );
      }
    } catch (e) {
      if (mounted) {
        showSmartSpendNotice(
          context,
          e is ApiException
              ? e.message
              : AppLocalizations.of(context).appWeCouldnTSendYour,
        );
      }
    } finally {
      if (mounted) setState(() => _submitting = false);
    }
  }

  Future<void> _closeTicket(SupportTicket ticket) async {
    final l10n = AppLocalizations.of(context);
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: Text(l10n.supportCloseConfirmTitle),
        content: Text(l10n.supportCloseConfirmBody),
        actions: [
          TextButton(
            onPressed: () => Navigator.of(ctx).pop(false),
            child: Text(l10n.signOutCancel),
          ),
          TextButton(
            onPressed: () => Navigator.of(ctx).pop(true),
            child: Text(l10n.supportCloseTicketAction),
          ),
        ],
      ),
    );
    if (confirmed != true || !mounted) return;

    try {
      await ref.read(supportRepositoryProvider).closeTicket(ticket.id);
      if (!mounted) return;
      ref.invalidate(mySupportTicketsProvider);
      showSmartSpendNotice(context, l10n.supportTicketClosedNotice);
    } on ApiException catch (e) {
      if (mounted) showSmartSpendNotice(context, e.message);
    } on Object {
      if (mounted) showSmartSpendNotice(context, l10n.genericActionFailed);
    }
  }

  Future<void> _followUpTicket(SupportTicket ticket) async {
    final l10n = AppLocalizations.of(context);
    final reply = await showDialog<String>(
      context: context,
      builder: (_) => const _FollowUpDialog(),
    );
    if (reply == null || !mounted) return;

    try {
      await ref
          .read(supportRepositoryProvider)
          .followUp(id: ticket.id, message: reply);
      if (!mounted) return;
      ref.invalidate(mySupportTicketsProvider);
      showSmartSpendNotice(context, l10n.helpTicketFollowUpSent);
    } on ApiException catch (e) {
      if (mounted) showSmartSpendNotice(context, e.message);
    } on Object {
      if (mounted) showSmartSpendNotice(context, l10n.genericActionFailed);
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final colors = context.smartSpendColors;
    final textTheme = Theme.of(context).textTheme;
    final ticketsAsync = ref.watch(mySupportTicketsProvider);

    return Scaffold(
      appBar: AppBar(title: Text(l10n.helpCenterTitle)),
      body: SingleChildScrollView(
        padding: const EdgeInsets.all(SmartSpendSpacing.screen),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            // FAQs
            Text(l10n.helpFaqSection, style: textTheme.titleMedium),
            const SizedBox(height: SmartSpendSpacing.sm),
            Card(
              elevation: 0,
              shape: RoundedRectangleBorder(
                borderRadius: BorderRadius.circular(SmartSpendRadii.md),
                side: BorderSide(color: colors.border),
              ),
              child: ListView.separated(
                shrinkWrap: true,
                physics: const NeverScrollableScrollPhysics(),
                itemCount: _faqs.length,
                separatorBuilder: (ctx, i) => const Divider(height: 1),
                itemBuilder: (ctx, i) {
                  final faq = _faqs[i];
                  return ExpansionTile(
                    title: Text(faq.q, style: textTheme.titleSmall),
                    childrenPadding: const EdgeInsets.all(SmartSpendSpacing.md),
                    children: [
                      Text(
                        faq.a,
                        style: textTheme.bodySmall?.copyWith(
                          color: colors.mutedForeground,
                          height: 1.4,
                        ),
                      ),
                    ],
                  );
                },
              ),
            ),
            const SizedBox(height: SmartSpendSpacing.xl),

            // Submit Ticket
            Text(l10n.helpTicketSection, style: textTheme.titleMedium),
            const SizedBox(height: SmartSpendSpacing.sm),
            TextField(
              controller: _subjectController,
              onChanged: (_) {
                if (_subjectError != null) {
                  setState(() => _subjectError = null);
                }
              },
              decoration: InputDecoration(
                labelText: l10n.helpTicketSubject,
                hintText: l10n.helpTicketSubject,
                helperText: l10n.helpTicketSubjectHelper,
                errorText: _subjectError,
              ),
            ),
            const SizedBox(height: SmartSpendSpacing.md),
            TextField(
              controller: _messageController,
              maxLines: 4,
              onChanged: (_) {
                if (_messageError != null) {
                  setState(() => _messageError = null);
                }
              },
              decoration: InputDecoration(
                labelText: l10n.helpTicketMessage,
                hintText: l10n.helpTicketMessage,
                helperText: l10n.helpTicketMessageHelper,
                errorText: _messageError,
              ),
            ),
            const SizedBox(height: SmartSpendSpacing.md),
            SmartSpendButton(
              label: l10n.helpTicketSubmit,
              variant: ButtonVariant.primary,
              busy: _submitting,
              onPressed: _submitting ? null : _submitTicket,
            ),
            const SizedBox(height: SmartSpendSpacing.xl),

            // Ticket History
            Text(l10n.helpMyTickets, style: textTheme.titleMedium),
            const SizedBox(height: SmartSpendSpacing.sm),
            ticketsAsync.when(
              loading: () => const Center(child: CircularProgressIndicator()),
              error: (err, _) => ErrorState(
                message: AppLocalizations.of(context).appWeCanTLoadYour2,
                retryLabel: l10n.retry,
                onRetry: () => ref.invalidate(mySupportTicketsProvider),
              ),
              data: (List<SupportTicket> tickets) {
                if (tickets.isEmpty) {
                  return Padding(
                    padding: const EdgeInsets.symmetric(
                      vertical: SmartSpendSpacing.lg,
                    ),
                    child: Center(
                      child: Text(
                        AppLocalizations.of(context).appNoPastTickets,
                        style: textTheme.bodyMedium?.copyWith(
                          color: colors.mutedForeground,
                        ),
                      ),
                    ),
                  );
                }
                return Card(
                  elevation: 0,
                  shape: RoundedRectangleBorder(
                    borderRadius: BorderRadius.circular(SmartSpendRadii.md),
                    side: BorderSide(color: colors.border),
                  ),
                  child: ListView.separated(
                    shrinkWrap: true,
                    physics: const NeverScrollableScrollPhysics(),
                    itemCount: tickets.length,
                    separatorBuilder: (ctx, i) => const Divider(height: 1),
                    itemBuilder: (ctx, i) {
                      final t = tickets[i];
                      final reply = t.response;
                      return ExpansionTile(
                        initiallyExpanded: reply != null && i == 0,
                        title: Text(t.subject, style: textTheme.titleSmall),
                        subtitle: Text(
                          [
                            switch (t.status) {
                              'resolved' => l10n.helpTicketAnswered,
                              'closed' => l10n.helpTicketClosed,
                              'in_progress' => l10n.helpTicketInProgress,
                              _ => l10n.helpTicketWaiting,
                            },
                            DateWords.of(context).date(t.createdAt),
                          ].join(' · '),
                          style: textTheme.bodySmall?.copyWith(
                            color: colors.mutedForeground,
                          ),
                        ),
                        expandedCrossAxisAlignment: CrossAxisAlignment.start,
                        childrenPadding: const EdgeInsets.fromLTRB(
                          SmartSpendSpacing.lg,
                          0,
                          SmartSpendSpacing.lg,
                          SmartSpendSpacing.md,
                        ),
                        children: [
                          Text(t.message, style: textTheme.bodyMedium),
                          if (reply != null) ...[
                            const SizedBox(height: SmartSpendSpacing.md),
                            Text(
                              l10n.helpTicketReply,
                              style: textTheme.labelLarge?.copyWith(
                                color: colors.accent,
                              ),
                            ),
                            const SizedBox(height: SmartSpendSpacing.xs),
                            Text(reply, style: textTheme.bodyMedium),
                          ],
                          const SizedBox(height: SmartSpendSpacing.sm),
                          Wrap(
                            alignment: WrapAlignment.end,
                            spacing: SmartSpendSpacing.sm,
                            children: [
                              if (reply != null ||
                                  t.status == 'resolved' ||
                                  t.status == 'closed')
                                TextButton.icon(
                                  icon: const Icon(
                                    Icons.reply_rounded,
                                    size: 18,
                                  ),
                                  label: Text(l10n.helpTicketFollowUp),
                                  onPressed: () => _followUpTicket(t),
                                ),
                              if (t.status != 'closed' &&
                                  t.status != 'resolved')
                                TextButton.icon(
                                  icon: const Icon(
                                    Icons.check_circle_outline_rounded,
                                    size: 18,
                                  ),
                                  label: Text(l10n.supportCloseTicketAction),
                                  onPressed: () => _closeTicket(t),
                                ),
                            ],
                          ),
                        ],
                      );
                    },
                  ),
                );
              },
            ),
          ],
        ),
      ),
    );
  }
}

class _FollowUpDialog extends StatefulWidget {
  const _FollowUpDialog();

  @override
  State<_FollowUpDialog> createState() => _FollowUpDialogState();
}

class _FollowUpDialogState extends State<_FollowUpDialog> {
  final _controller = TextEditingController();
  String? _error;

  @override
  void dispose() {
    _controller.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    return AlertDialog(
      title: Text(l10n.helpTicketFollowUpTitle),
      content: TextField(
        controller: _controller,
        maxLines: 4,
        autofocus: true,
        onChanged: (_) {
          if (_error != null) setState(() => _error = null);
        },
        decoration: InputDecoration(
          labelText: l10n.helpTicketMessage,
          helperText: l10n.helpTicketMessageHelper,
          errorText: _error,
        ),
      ),
      actions: [
        TextButton(
          onPressed: () => Navigator.of(context).pop(),
          child: Text(l10n.signOutCancel),
        ),
        TextButton(
          onPressed: () {
            final text = _controller.text.trim();
            if (text.length < 10) {
              setState(() => _error = l10n.helpTicketMessageTooShort);
              return;
            }
            Navigator.of(context).pop(text);
          },
          child: Text(l10n.helpTicketSubmit),
        ),
      ],
    );
  }
}
