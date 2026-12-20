// SPDX-License-Identifier: AGPL-3.0-only
pragma solidity 0.8.28;

/// @title AuspexSigns
/// @notice Answers on chain whether Auspex anchored a public sign. It keeps one sha256 Merkle root per anchor, over
/// that anchor's signs only. A root is written once and never changes. No owner, no upgrade path, no funds.
/// @dev Only `signer`, the anchor wallet published at https://auspexagent.com/v1/anchors, can store a root, so a
/// true answer means: the holder of that key stored a root that contains this exact text. It does not mean that the
/// text is correct, and the key is an ECDSA key like every wallet on this chain. The full record, with its
/// post-quantum signatures, is at /v1/anchors/{id}; anyone can rebuild every root here from it.
///
/// The roots in AuspexAnchors also cover seal commits, which are 32 bytes chosen by any visitor. A visitor could
/// hash a made-up sign text and submit it as a seal, so those roots must not be used to prove a sign. These can.
contract AuspexSigns {
    address public immutable signer;

    /// @notice Root over the signs of an anchor; zero when none is stored.
    mapping(uint256 anchorId => bytes32) public signsRoot;

    event Stored(uint256 indexed anchorId, bytes32 signsRoot);

    error NotSigner();
    error BadInput();
    error AlreadyStored(uint256 anchorId);

    constructor() {
        signer = msg.sender;
    }

    function store(uint256[] calldata anchorIds, bytes32[] calldata roots) external {
        if (msg.sender != signer) revert NotSigner();
        if (anchorIds.length == 0 || anchorIds.length != roots.length) revert BadInput();
        for (uint256 i; i < anchorIds.length; ++i) {
            if (roots[i] == 0) revert BadInput();
            if (signsRoot[anchorIds[i]] != 0) revert AlreadyStored(anchorIds[i]);
            signsRoot[anchorIds[i]] = roots[i];
            emit Stored(anchorIds[i], roots[i]);
        }
    }

    /// @notice True only if `text` is, byte for byte, a sign in anchor `anchorId`.
    /// @param text The sign's AUSPEX-SIGN1 text, from /v1/signs/{id}/proof.
    /// @param proof Sibling hashes from the sign's leaf up to the root, from the same address.
    /// @dev Takes the text, not its hash: a bare hash could be an inner node of the tree. An inner node is the hash of
    /// 64 bytes, and every sign text is longer, so the length check rules that out.
    function verify(uint256 anchorId, bytes calldata text, bytes32[] calldata proof) external view returns (bool) {
        bytes32 root = signsRoot[anchorId];
        if (root == 0 || text.length <= 64 || bytes13(text[:13]) != "AUSPEX-SIGN1\n") return false;
        bytes32 h = sha256(text);
        for (uint256 i; i < proof.length; ++i) {
            bytes32 s = proof[i];
            h = h < s ? sha256(abi.encodePacked(h, s)) : sha256(abi.encodePacked(s, h));
        }
        return h == root;
    }
}
