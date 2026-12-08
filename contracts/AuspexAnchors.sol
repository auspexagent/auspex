// SPDX-License-Identifier: AGPL-3.0-only
pragma solidity 0.8.28;

/// @title AuspexAnchors
/// @notice A public log of Auspex anchor roots. Each call emits one event; nothing is stored and nothing can be
/// changed or removed later. There is no owner, no upgrade path and no funds: anyone may call it, and readers
/// trust only the events whose `by` is the anchor signer published at https://auspexagent.com/v1/anchors.
/// @dev `root` is a sha256 Merkle root over the anchored leaves (signs, seal commits, verdict hashes);
/// `sigsHash` is sha256(ML-DSA-65 signature || SLH-DSA signature) over the root statement; `keyFp` is
/// sha256(ML-DSA-65 public key || SLH-DSA public key). The leaves, statement and signatures are served at
/// /v1/anchors/{id}, so anyone can rebuild the root and check both signatures against /v1/pq.
contract AuspexAnchors {
    event Anchored(address indexed by, uint256 indexed id, bytes32 root, bytes32 sigsHash, bytes32 keyFp);

    function anchor(uint256 id, bytes32 root, bytes32 sigsHash, bytes32 keyFp) external {
        emit Anchored(msg.sender, id, root, sigsHash, keyFp);
    }
}
