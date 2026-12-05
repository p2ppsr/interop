// Each label identifies one independently observed assertion, including its negative result.
const common = {
  encoding: [
    'exactRegistrationBytes', 'oneNineteenTwentyByteBodies', 'leadingZeros', 'trailingAliasRejected',
    'invalidBase58Rejected', 'caseRules', 'invalidTagRejected', 'extraBytesRejected', 'nonMinimalPushRejected',
    'duplicateCborKeyRejected', 'wrongVoutOrValueRejected', 'missingConsumedInputRejected',
    'registrationByteLimit', 'requestResponseByteLimit', 'nearLimitNoSignatureRelease', 'wrongProfileSpellingRejected'
  ],
  discovery: [
    'wrongChainRejected', 'wrongHashRejected', 'wrongProfileFieldRejected', 'unsupportedAssetOrAmountRejected',
    'incompleteSynchronizationUnavailable', 'completeEmptyOnly', 'duplicateResultDeduplicated', 'conflictingResultRejected',
    'verifiedArchiveFound', 'restartAndProviderLoss', 'unconfirmedAncestryValidated', 'confirmedAncestryValidated',
    'doubleSpendRejected', 'chainReorganizationReconciled'
  ],
  certification: [
    'unsafeTextOnly', 'unsafeBinaryRejected', 'unsafeIsolation', 'unsignedOrUntrustedRegisterRejected', 'wrongBuildRejected', 'wrongRoleRejected',
    'wrongProfileRejected', 'wrongModeRejected', 'expiredGrantRejected', 'withdrawnGrantRejected',
    'suspendedGrantRejected', 'futureGrantRejected', 'epochRollbackRejectedAfterRestart', 'epochEquivocationRejected',
    'unknownRootRejected', 'unavailableDataRejectsNewAction', 'clockSkewCannotAuthorizeStaleDecision',
    'storedPaymentRecoveryAfterStatusChange'
  ]
};
const endpoint = {
  endpoint: [
    'successfulExactPayment', 'wrongAuthenticatedPayeeRejected', 'unauthorizedAuthenticatedServiceRejected',
    'nameAndPeerBinding', 'dnsChangeRevalidated', 'mixedOrPrivateAddressRejected', 'redirectTargetRevalidatedOrDeclined',
    'attackerQrCannotOverridePinnedBeneficiary', 'cachedQrCannotOverridePinnedBeneficiary',
    'chainConflictPreventsNewCredit', 'reorganizationReconciled', 'processorAcceptsOnlyExactTxid',
    'replicaLossRecovers', 'primaryFailoverRecovers', 'authenticatedRestoreRecovers',
    'staleRestoreFenced', 'durableCreditDeduplicates', 'revisionMonotonic', 'incompleteEvidencePending',
    'personalEvidencePurged', 'pendingClaimsRetained', 'terminalStatusRetainedThirtyDays',
    'deduplicationRetained', 'versionedKeyRestore'
  ],
  crashRecovery: [
    'beforeAndAfterDurableClaim', 'noEffectBeforeDurableClaim', 'beforeAndAfterExternalPublication',
    'beforeAndAfterProcessorAcceptance', 'beforeAndAfterTopicAdmission', 'unrelatedTopicCannotAuthorizeCredit',
    'beforeAndAfterInboxWrite', 'beforeAndAfterWalletInsertion', 'beforeAndAfterAcknowledgment',
    'zeroClientRequestsAfterCrash', 'exactSignedTransactionResumed', 'zeroDuplicateCredits',
    'restartAfterLostResponseAndExpiry', 'parallelDuplicateSubmissions', 'splitBrainOrPartitionFenced',
    'clockSkewDoesNotPermitNewPublicationAfterExpiry'
  ],
  fulfillment: [
    'processorAcceptanceBeforeThreshold', 'unavailableEvidenceHoldsOrder', 'independentInclusionAndExactDepth',
    'repeatedRevisionsDoNotDuplicateRelease', 'reorgBeforeFulfillmentHoldsOrder',
    'reorgAfterFulfillmentReversesAccounting', 'reacceptancePreservesOneOrderHistory'
  ]
};
const addressed = {
  addressedInvoice: [
    'issuedAndSpentBeforeFirstBlock', 'unminedIssuanceAncestor', 'freshProcessorAnchor', 'independentMerkleAnchor',
    'missingInvalidOrConflictingAncestryRejected', 'cancelSettleRace', 'eachKeySpendsAlone', 'duplicateKeysRejected',
    'reversedScriptOrderRejected', 'changedTemplateRejected', 'cancellationWithoutCheckout',
    'payerImpostorRejected', 'parallelSamePayerAttempts', 'cancellationNeverAccepted', 'reorganization',
    'twoOptionsBothOrders', 'oneSelectedMarkerSpend', 'unsupportedOtherAssetInteroperates',
    'duplicateNestedMixedOptionsRejected', 'changedSelectionRejected', 'wrongPriceRejected',
    'optionRaceAndPolicyRefusal', 'uncertifiedModeAndCrossSchemeRejected', 'exactTermsAndSignature',
    'sealedDisclosureIsolation', 'viewerReplayAndWrongOpeningRejected', 'publicMutualConsent',
    'lostKeyNoPublicFallback', 'privateIntroductionAcrossRestart', 'idempotentCodeAndScopedConsent'
  ]
};
const byProfile = {
  'bsv-pay': { reusableCancellation: ['canonicalIssuerKeySpend', 'nonCanonicalOrThirdPartyCancellationRejected'] },
  'expiring-pay': {
    reusableCancellation: ['canonicalIssuerKeySpend', 'nonCanonicalOrThirdPartyCancellationRejected'],
    expiry: ['beforeDeadlineAccepted', 'atAndAfterDeadlineNoNewApprovalSignatureOrPublication',
      'signedBytesRemainValid', 'previouslyPublishedPaymentRecovers', 'thirdPartyPublicationAfterExpiryReconciles']
  },
  'intrinsic-tip': {
    intrinsic: ['exactOneSatoshiBurnSuffix', 'emptyAndTrueStackSpendsFail', 'spendableSubstituteRejected',
      'bsvAndEligible1Color', 'secondProviderOfflineRecovery', 'confirmedCache', 'changedAssetRejected',
      'orphanedIssuanceRevalidated', 'brokenPermanentDestinationStopsPayment']
  },
  'legacy-address': {
    legacy: ['addressOnlyTerms', 'payerBroadcastAndRecipientScan', 'lastEligibleAndFirstIneligibleStage',
      'skippedAndFinalStage', 'unknownStageAndCutoffRejected', 'substitutedOutputRejected',
      'expiryBetweenSigningAndBroadcast', 'priorBroadcastConfirmsAfterDeadline']
  },
  'swap-offer': {
    swap: ['tokenForTokenTokenForBsvAndBsvForToken', 'swappedAssetRejected', 'changedOutputRejected',
      'excessAssetRejected', 'spentFundingRejected', 'partialFillRejected', 'secondTakerRejected',
      'makerCrashAfterCountersign', 'exactTwoLegRecoveryAfterLostResponse', 'missingAdmissionPending',
      'deliveryCapBeforeSignature', 'exactTwoDeliveryBodies', 'wrongBeneficiaryAckRejected', 'originalDeadlineEnforced']
  },
  auction: {
    auction: ['verifiedLotProvenance', 'conflictingRaises', 'exactSatoshiRefund', 'wrongAssetOrCustodyRejected',
      'insufficientBidRejected', 'noSale', 'earliestClosingHeight', 'offlineSellerAndBidder',
      'chainOrderAndReorganization', 'publicStateReconstruction']
  },
  crowdfund: {
    crowdfunding: ['eachPledgeSignatureVerified', 'sourceInputsReconstructed', 'duplicateOrSpentInputsRejected',
      'completeWhileAllContributorsAndSponsorOffline', 'fixedOutputsCannotChange', 'signatureReplay',
      'differentSufficientSets', 'feeInsufficiencyRejected', 'incompleteTokenBackingRejected']
  },
  'fixed-key-invoice': {
    fixedInvoice: ['exactFixedKeyAndAmount', 'withAndWithoutChange', 'underpaymentRejected', 'redirectionRejected',
      'malformedSuffixRejected', 'wrongVersionOrSighashRejected', 'wrongMarkerPositionRejected',
      'sharedDesignatedOutputRejected']
  }
};
const settlement = {
  direct: ['exactBrc29AndBrc207Derivation', 'recipientReceivesOneCredit', 'wrongModeOrRemittanceRejected',
    'changedPrefixSuffixOrBeneficiaryRejected'],
  facilitated: ['exactBrc29AndBrc207Derivation', 'facilitatorCannotSpendBeneficiaryOutput',
    'forgedDelegationAndWrongCustodyRejected', 'deliveryPrecedesConfirmation', 'payeeSignatureRequired',
    'recoveredCollectionFromNull', 'interruptedPagination', 'wrongKeyCursorRejected', 'partialReadAndSizeBoundary',
    'duplicateAckSafe', 'forgedProofRejected', 'statusAfterRouteOutage', 'independentTopicEvidence']
};
const privacy = {
  disclosure: ['twoIndependentIssuersMeetThreshold', 'duplicateIssuerRejected', 'wrongSubjectOrAttributeRejected',
    'revokedStaleOrUntrustedCertificateRejected', 'requiredRevocationCheckEnforced', 'deniedLookupFailsClosed',
    'venueMismatchRejected', 'advisoryThresholdAndSplitWindow', 'unboundLegacyAndUnavailableConversion',
    'independentConsentBothDirections', 'crossSessionCrossVerifierAndCrossPolicyReplayRejected',
    'expiredChallengeRejected', 'noUnintendedDisclosureInArtifacts', 'policyEnvelopeAndNestedBinding',
    'policyPollAndRestart', 'noReservationBeforeConsent', 'firstReadyReservesAtMostOnce']
};
const overlay = {
  overlay: ['issuanceAndSpendWithoutReplacement', 'duplicateSubmissions', 'spentResultWithdrawn',
    'reorganizationRestoresCorrectState', 'isolatedChains', 'hashOnlyLookup', 'strictResponseShape',
    'allProvidersEmptyOnly', 'emptyAndTimeoutUnavailable', 'noHostsUnavailable', 'archivedPositiveWins']
};

export function requiredEpicCases({ profile, role, mode }) {
  const name = profile.slice('https://brc.dev/epic/v1/'.length);
  const hasEndpoint = ['bsv-pay', 'expiring-pay', 'bsv-invoice', '1color-invoice', 'intrinsic-tip', 'swap-offer'].includes(name);
  return {
    ...common,
    ...(hasEndpoint && ['issuer', 'payer', 'receiver', 'facilitator', 'taker'].includes(role) ? endpoint : {}),
    ...(['bsv-invoice', '1color-invoice'].includes(name) ? addressed : {}),
    ...byProfile[name],
    ...(name === 'crowdfund' && mode === 'basic' ? {
      crowdfundingBasic: ['disjointSetsEachCreateExactPayout', 'onlyEachSetsOwnFundsConsumed',
        'assemblerRejectsExcessFee', 'additionalInputsCannotChangeCommittedPledge']
    } : {}),
    ...(Object.hasOwn(settlement, mode) ? { settlement: settlement[mode] } : {}),
    ...(mode === 'disclosure' ? privacy : {}),
    ...(role === 'overlay' ? overlay : {})
  };
}
